'use client';

import {useEffect,useRef,useState,useCallback} from 'react';
import {Mic,MicOff,Video,VideoOff,Phone,PhoneOff,Volume2} from 'lucide-react';
import {ToolbarButton} from '@ui-sdk/react/toolbar';
import {configuredOrigin} from '../../bridge/origin.mjs';
import {randomParticipantName,readParticipantName} from '../lib/participant.mjs';
import styles from './call-bar.module.css';

type PeerMeta = {
 id:string;
 name:string;
 micMuted:boolean;
 camOn:boolean;
 systemAudio:boolean;
};

type RemotePeerView = PeerMeta & {
 stream:MediaStream;
 hasVideo:boolean;
};

type Props = {
 endpoint:string;
 token:string;
 id:string;
 admissionToken?:string;
 onNotice?:(message:string,isError?:boolean)=>void;
 onAudioStreamsChange?:(streams:MediaStream[])=>void;
};

function MediaTile({name,stream,hasVideo,micMuted,systemAudio,muted}:{name:string;stream:MediaStream|null;hasVideo:boolean;micMuted:boolean;systemAudio:boolean;muted:boolean}){
 const videoRef=useRef<HTMLVideoElement>(null);
 const audioRef=useRef<HTMLAudioElement>(null);

 useEffect(()=>{
  if(videoRef.current&&stream)videoRef.current.srcObject=hasVideo?stream:null;
  if(audioRef.current&&stream&&!muted)audioRef.current.srcObject=stream;
 },[stream,hasVideo,muted]);

 return <div className={`${styles.tile}${hasVideo?'':` ${styles.tileCompact}`}`}>
  {hasVideo&&<video ref={videoRef} className={styles.video} autoPlay playsInline muted/>}
  {!muted&&<audio ref={audioRef} autoPlay playsInline/>}
  <div className={styles.tileMeta}>
   <span className={styles.tileName} title={name}>{name}</span>
   {systemAudio&&<span className={styles.badge}>Audio</span>}
   {micMuted&&<span className={styles.badgeMuted}>Muted</span>}
  </div>
 </div>;
}

export function CallOverlay({localName,localStream,localCamOn,micMuted,systemAudioOn,remotes}:{localName:string;localStream:MediaStream|null;localCamOn:boolean;micMuted:boolean;systemAudioOn:boolean;remotes:RemotePeerView[]}){
 return <div className={styles.strip} aria-label="Call participants">
  <MediaTile name={`${localName} (You)`} stream={localStream} hasVideo={localCamOn} micMuted={micMuted} systemAudio={systemAudioOn} muted/>
  {remotes.map(p=><MediaTile key={p.id} name={p.name} stream={p.stream} hasVideo={p.hasVideo} micMuted={p.micMuted} systemAudio={p.systemAudio} muted={false}/>)}
 </div>;
}

export function useCallSession({endpoint,token,id,admissionToken,onNotice,onAudioStreamsChange}:Props){
 const [joined,setJoined]=useState(false);
 const [joining,setJoining]=useState(false);
 const [micMuted,setMicMuted]=useState(false);
 const [camOn,setCamOn]=useState(false);
 const [systemAudioOn,setSystemAudioOn]=useState(false);
 const [localName,setLocalName]=useState('Participant');
 const [remotes,setRemotes]=useState<RemotePeerView[]>([]);
 const [localPreview,setLocalPreview]=useState<MediaStream|null>(null);

 const wsRef=useRef<WebSocket|null>(null);
 const selfIdRef=useRef('');
 const iceServersRef=useRef<RTCIceServer[]>([]);
 const pcsRef=useRef<Map<string,RTCPeerConnection>>(new Map());
 const pendingCandidatesRef=useRef<Map<string,RTCIceCandidateInit[]>>(new Map());
 const remoteMetaRef=useRef<Map<string,PeerMeta>>(new Map());
 const remoteStreamsRef=useRef<Map<string,MediaStream>>(new Map());
 const localAudioTrackRef=useRef<MediaStreamTrack|null>(null);
 const localVideoTrackRef=useRef<MediaStreamTrack|null>(null);
 const systemAudioTrackRef=useRef<MediaStreamTrack|null>(null);
 const onNoticeRef=useRef(onNotice);
 const onAudioChangeRef=useRef(onAudioStreamsChange);
 onNoticeRef.current=onNotice;
 onAudioChangeRef.current=onAudioStreamsChange;

 const emitAudioStreams=useCallback(()=>{
  const streams:MediaStream[]=[];
  const localTracks=[localAudioTrackRef.current,systemAudioTrackRef.current].filter((t):t is MediaStreamTrack=>!!t&&t.readyState==='live');
  if(localTracks.length)streams.push(new MediaStream(localTracks));
  for(const s of remoteStreamsRef.current.values()){
   if(s.getAudioTracks().length)streams.push(s);
  }
  onAudioChangeRef.current?.(streams);
 },[]);

 const syncRemotes=useCallback(()=>{
  const list:RemotePeerView[]=[];
  for(const [peerId,meta] of remoteMetaRef.current){
   const stream=remoteStreamsRef.current.get(peerId)||new MediaStream();
   remoteStreamsRef.current.set(peerId,stream);
   const hasVideo=meta.camOn&&stream.getVideoTracks().some(t=>t.readyState==='live');
   list.push({...meta,stream,hasVideo});
  }
  setRemotes(list);
  emitAudioStreams();
 },[emitAudioStreams]);

 const sendSignal=useCallback((payload:Record<string,unknown>)=>{
  const ws=wsRef.current;
  if(ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(payload));
 },[]);

 const syncLocalPreview=useCallback(()=>{
  const tracks=[localVideoTrackRef.current].filter((t):t is MediaStreamTrack=>!!t&&t.readyState==='live');
  setLocalPreview(tracks.length?new MediaStream(tracks):null);
  emitAudioStreams();
 },[emitAudioStreams]);

 const closePeer=useCallback((peerId:string)=>{
  const pc=pcsRef.current.get(peerId);
  if(pc){pc.close();pcsRef.current.delete(peerId);}
  pendingCandidatesRef.current.delete(peerId);
  remoteMetaRef.current.delete(peerId);
  remoteStreamsRef.current.delete(peerId);
  syncRemotes();
 },[syncRemotes]);

 const createPeerConnection=useCallback((remoteId:string,initiateOffer:boolean)=>{
  const existing=pcsRef.current.get(remoteId);
  if(existing)return existing;

  const pc=new RTCPeerConnection({iceServers:iceServersRef.current});
  pcsRef.current.set(remoteId,pc);

  const remoteStream=remoteStreamsRef.current.get(remoteId)||new MediaStream();
  remoteStreamsRef.current.set(remoteId,remoteStream);

  const attachTrack=(track:MediaStreamTrack|null)=>{
   if(track&&track.readyState==='live')pc.addTrack(track,new MediaStream([track]));
  };
  attachTrack(localAudioTrackRef.current);
  attachTrack(localVideoTrackRef.current);
  attachTrack(systemAudioTrackRef.current);

  pc.onicecandidate=event=>{
   if(event.candidate)sendSignal({type:'signal',to:remoteId,candidate:event.candidate.toJSON()});
  };

  pc.ontrack=event=>{
   if(!remoteStream.getTrackById(event.track.id)){
    remoteStream.addTrack(event.track);
   }
   event.track.onended=()=>syncRemotes();
   syncRemotes();
  };

  pc.onconnectionstatechange=()=>{
   if(pc.connectionState==='failed'){
    pc.restartIce?.();
   }
  };

  if(initiateOffer){
   void (async()=>{
    try{
     const offer=await pc.createOffer();
     await pc.setLocalDescription(offer);
     sendSignal({type:'signal',to:remoteId,description:pc.localDescription});
    }catch{/* ignore race if closed */}
   })();
  }
  return pc;
 },[sendSignal,syncRemotes]);

 const renegotiateAll=useCallback(async()=>{
  for(const [remoteId,pc] of pcsRef.current){
   if(pc.signalingState!=='stable')continue;
   try{
    const offer=await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal({type:'signal',to:remoteId,description:pc.localDescription});
   }catch{/* ignore */}
  }
 },[sendSignal]);

 const leave=useCallback(()=>{
  wsRef.current?.close();
  wsRef.current=null;
  for(const pc of pcsRef.current.values())pc.close();
  pcsRef.current.clear();
  pendingCandidatesRef.current.clear();
  remoteMetaRef.current.clear();
  remoteStreamsRef.current.clear();
  localAudioTrackRef.current?.stop();
  localAudioTrackRef.current=null;
  localVideoTrackRef.current?.stop();
  localVideoTrackRef.current=null;
  systemAudioTrackRef.current?.stop();
  systemAudioTrackRef.current=null;
  setLocalPreview(null);
  setRemotes([]);
  setJoined(false);
  setJoining(false);
  setMicMuted(false);
  setCamOn(false);
  setSystemAudioOn(false);
  onAudioChangeRef.current?.([]);
 },[]);

 useEffect(()=>()=>leave(),[leave,endpoint,token,id,admissionToken]);

 const join=useCallback(async()=>{
  if(joined||joining)return;
  if(typeof RTCPeerConnection==='undefined'){
   onNoticeRef.current?.('WebRTC calling is unavailable in this browser.',true);
   return;
  }
  setJoining(true);
  try{
   const safeEndpoint=configuredOrigin(endpoint);
   const iceRes=await fetch(new URL('/rtc/ice',safeEndpoint),{
    cache:'no-store',
    headers:{Authorization:`Bearer ${token}`,...(admissionToken?{'X-Admission-Token':admissionToken}:{})}
   });
   const iceData=await iceRes.json().catch(()=>({}));
   if(!iceRes.ok)throw Error(typeof iceData?.error==='string'?iceData.error:'Could not initialize call.');
   iceServersRef.current=Array.isArray(iceData.iceServers)?iceData.iceServers:[];

   let startMuted=false;
   if(navigator.mediaDevices?.getUserMedia){
    try{
     const micStream=await navigator.mediaDevices.getUserMedia({audio:true});
     localAudioTrackRef.current=micStream.getAudioTracks()[0]||null;
    }catch{
     startMuted=true;
     onNoticeRef.current?.('Microphone unavailable — joined in listen-only mode.');
    }
   }else{
    startMuted=true;
   }
   setMicMuted(startMuted);

   const name=readParticipantName(window.sessionStorage,randomParticipantName());
   setLocalName(name);

   const wsUrl=new URL(`/rtc/${encodeURIComponent(id)}`,safeEndpoint);
   wsUrl.protocol=wsUrl.protocol==='https:'?'wss:':'ws:';
   wsUrl.searchParams.set('name',name);
   const protocols=['tandivue-rtc1',`bearer.${token}`,...(admissionToken?[`admit.${admissionToken}`]:[])];
   const ws=new WebSocket(wsUrl,protocols);
   wsRef.current=ws;

   ws.onopen=()=>{
    setJoining(false);
    setJoined(true);
    sendSignal({type:'state',micMuted:startMuted,camOn:false,systemAudio:false,name});
    emitAudioStreams();
   };

   ws.onmessage=async event=>{
    let msg:Record<string,unknown>;
    try{msg=JSON.parse(String(event.data));}catch{return;}
    if(msg.type==='welcome'&&typeof msg.selfId==='string'){
     selfIdRef.current=msg.selfId;
     const peers=Array.isArray(msg.peers)?(msg.peers as PeerMeta[]):[];
     for(const peer of peers){
      remoteMetaRef.current.set(peer.id,peer);
      createPeerConnection(peer.id,true);
     }
     syncRemotes();
     return;
    }
    if(msg.type==='peer-joined'&&msg.peer&&typeof msg.peer==='object'){
     const peer=msg.peer as PeerMeta;
     remoteMetaRef.current.set(peer.id,peer);
     createPeerConnection(peer.id,false);
     syncRemotes();
     return;
    }
    if(msg.type==='peer-state'&&msg.peer&&typeof msg.peer==='object'){
     const peer=msg.peer as PeerMeta;
     remoteMetaRef.current.set(peer.id,peer);
     syncRemotes();
     return;
    }
    if(msg.type==='peer-left'&&typeof msg.id==='string'){
     closePeer(msg.id);
     return;
    }
    if(msg.type==='signal'&&typeof msg.from==='string'){
     const from=msg.from;
     const pc=createPeerConnection(from,false);
     try{
      if(msg.description&&typeof msg.description==='object'){
       const desc=msg.description as RTCSessionDescriptionInit;
       const polite=selfIdRef.current.localeCompare(from)>0;
       if(desc.type==='offer'&&pc.signalingState!=='stable'){
        if(!polite)return;
        await pc.setLocalDescription({type:'rollback'});
       }
       await pc.setRemoteDescription(desc);
       const queued=pendingCandidatesRef.current.get(from)||[];
       pendingCandidatesRef.current.delete(from);
       for(const candidate of queued)await pc.addIceCandidate(candidate).catch(()=>{});
       if(desc.type==='offer'){
        const answer=await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignal({type:'signal',to:from,description:pc.localDescription});
       }
      }else if(msg.candidate&&typeof msg.candidate==='object'){
       const cand=msg.candidate as RTCIceCandidateInit;
       if(pc.remoteDescription){
        await pc.addIceCandidate(cand).catch(()=>{});
       }else{
        const list=pendingCandidatesRef.current.get(from)||[];
        list.push(cand);
        pendingCandidatesRef.current.set(from,list);
       }
      }
     }catch{/* ignore transient SDP errors */}
    }
   };

   ws.onclose=event=>{
    if(event.code===4006)onNoticeRef.current?.('Call ended: you were removed by the host.',true);
    leave();
   };
   ws.onerror=()=>{};
  }catch(cause){
   leave();
   onNoticeRef.current?.((cause as Error).message||'Could not join call.',true);
  }
 },[joined,joining,endpoint,token,id,admissionToken,sendSignal,emitAudioStreams,createPeerConnection,syncRemotes,closePeer,leave]);

 const toggleMic=useCallback(()=>{
  const track=localAudioTrackRef.current;
  if(!track){
   onNoticeRef.current?.('No microphone track is active.',true);
   return;
  }
  const nextMuted=!micMuted;
  track.enabled=!nextMuted;
  setMicMuted(nextMuted);
  sendSignal({type:'state',micMuted:nextMuted});
 },[micMuted,sendSignal]);

 const toggleCam=useCallback(async()=>{
  if(camOn){
   const track=localVideoTrackRef.current;
   localVideoTrackRef.current=null;
   if(track){
    for(const pc of pcsRef.current.values()){
     const sender=pc.getSenders().find(s=>s.track===track);
     if(sender)pc.removeTrack(sender);
    }
    track.stop();
   }
   setCamOn(false);
   syncLocalPreview();
   sendSignal({type:'state',camOn:false});
   await renegotiateAll();
   return;
  }
  try{
   const stream=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:360},frameRate:{ideal:24}}});
   const track=stream.getVideoTracks()[0];
   if(!track)throw Error('No camera available.');
   localVideoTrackRef.current=track;
   for(const pc of pcsRef.current.values()){
    pc.addTrack(track,stream);
   }
   setCamOn(true);
   syncLocalPreview();
   sendSignal({type:'state',camOn:true});
   await renegotiateAll();
  }catch(cause){
   onNoticeRef.current?.((cause as Error).message||'Camera unavailable.',true);
  }
 },[camOn,syncLocalPreview,sendSignal,renegotiateAll]);

 const toggleSystemAudio=useCallback(async()=>{
  if(systemAudioOn){
   const track=systemAudioTrackRef.current;
   systemAudioTrackRef.current=null;
   if(track){
    for(const pc of pcsRef.current.values()){
     const sender=pc.getSenders().find(s=>s.track===track);
     if(sender)pc.removeTrack(sender);
    }
    track.stop();
   }
   setSystemAudioOn(false);
   emitAudioStreams();
   sendSignal({type:'state',systemAudio:false});
   await renegotiateAll();
   return;
  }
  if(!navigator.mediaDevices?.getDisplayMedia){
   onNoticeRef.current?.('System audio sharing is unavailable in this browser.',true);
   return;
  }
  try{
   const captured=await navigator.mediaDevices.getDisplayMedia({audio:true,video:true});
   captured.getVideoTracks().forEach(t=>t.stop());
   const audioTrack=captured.getAudioTracks()[0];
   if(!audioTrack)throw Error('No audio track was shared. Enable "Share audio" in the browser picker.');
   systemAudioTrackRef.current=audioTrack;
   audioTrack.onended=()=>{
    if(systemAudioTrackRef.current===audioTrack){
     systemAudioTrackRef.current=null;
     setSystemAudioOn(false);
     emitAudioStreams();
     sendSignal({type:'state',systemAudio:false});
     void renegotiateAll();
    }
   };
   const audioStream=new MediaStream([audioTrack]);
   for(const pc of pcsRef.current.values()){
    pc.addTrack(audioTrack,audioStream);
   }
   setSystemAudioOn(true);
   emitAudioStreams();
   sendSignal({type:'state',systemAudio:true});
   await renegotiateAll();
   onNoticeRef.current?.('Sharing system audio in call');
  }catch(cause){
   onNoticeRef.current?.((cause as Error).message||'Could not share system audio.',true);
  }
 },[systemAudioOn,emitAudioStreams,sendSignal,renegotiateAll]);

 return {
  joined,joining,micMuted,camOn,systemAudioOn,localName,localPreview,remotes,
  join,leave,toggleMic,toggleCam,toggleSystemAudio
 };
}

export function CallToolbarControls({call}:{call:ReturnType<typeof useCallSession>}){
 if(!call.joined){
  return <ToolbarButton disabled={call.joining} onClick={()=>void call.join()}><Phone size={13}/>{call.joining?'Joining…':'Join call'}</ToolbarButton>;
 }
 return <>
  <ToolbarButton aria-pressed={!call.micMuted} onClick={call.toggleMic}>{call.micMuted?<MicOff size={13}/>:<Mic size={13}/>}{call.micMuted?'Unmute':'Mute'}</ToolbarButton>
  <ToolbarButton aria-pressed={call.camOn} onClick={()=>void call.toggleCam()}>{call.camOn?<Video size={13}/>:<VideoOff size={13}/>}{call.camOn?'Cam on':'Cam off'}</ToolbarButton>
  <ToolbarButton aria-pressed={call.systemAudioOn} title="Share desktop or browser tab audio into the call" onClick={()=>void call.toggleSystemAudio()}><Volume2 size={13}/>{call.systemAudioOn?'Audio live':'Share audio'}</ToolbarButton>
  <ToolbarButton className="danger" onClick={call.leave}><PhoneOff size={13}/>Leave</ToolbarButton>
 </>;
}
