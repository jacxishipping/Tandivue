'use client';
import {configuredOrigin} from '../../../../bridge/origin.mjs';
import {use,useEffect,useState,useCallback} from 'react';
import {Stream} from '../../../components/stream';import {Button} from '../../../components/ui';
export default function Viewer({params}:{params:Promise<{id:string}>}){
 const {id}=use(params);
 const [connection,setConnection]=useState<{endpoint:string;token:string}|null>(null);
 const [control,setControl]=useState(false);
 const [controlActive,setControlActive]=useState(false);
 const [fullscreen,setFullscreen]=useState(false);
 const [notice,setNotice]=useState('');
 const release=useCallback((message:string)=>{setControl(false);setControlActive(false);setNotice(message);},[]);
 const handleControlState=useCallback((active:boolean)=>{setControlActive(active);},[]);
 useEffect(()=>{
  const p=new URLSearchParams(location.hash.slice(1));
  const endpoint=p.get('endpoint'),token=p.get('token');
  if(endpoint&&token){try{setConnection({endpoint:configuredOrigin(endpoint),token});}catch(error){setNotice((error as Error).message);}}
 },[]);
 useEffect(()=>{
  const sync=()=>setFullscreen(!!document.fullscreenElement);
  document.addEventListener('fullscreenchange',sync);
  return()=>document.removeEventListener('fullscreenchange',sync);
 },[]);
 function toggleFullscreen(){
  const op=document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen();
  op.catch(()=>setNotice('Fullscreen is unavailable in this browser.'));
 }
 return <main className="viewer"><div className="viewer-toolbar"><strong>▣ Tandivue</strong><span>{control?(controlActive?'Controlling':'Requesting control…'):'View only'}</span><Button onClick={()=>{setNotice('');setControl(v=>!v);}}>{control?'Release control':'Request control'}</Button><Button onClick={toggleFullscreen}>{fullscreen?'Exit fullscreen':'Fullscreen'}</Button></div>{notice&&<div className="viewer-notice" role="status">{notice}<Button aria-label="Dismiss notice" onClick={()=>setNotice('')}>×</Button></div>}{connection?<Stream {...connection} id={id} control={control} onControlState={handleControlState} onControlEnded={release}/>:<div className="empty"><h1>This link is incomplete</h1><p>Ask the host for the full share link, including its private fragment.</p></div>}</main>;
}
