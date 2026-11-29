'use client';
import {configuredOrigin} from '../../../../bridge/origin.mjs';
import {use,useEffect,useState,useCallback} from 'react';
import {Stream} from '../../../components/stream';import {Toast,ToastDescription,ToastRegion,ToastTitle,createToaster} from '@ui-sdk/react/toast';import {Toolbar,ToolbarButton} from '@ui-sdk/react/toolbar';
export default function Viewer({params}:{params:Promise<{id:string}>}){
 const {id}=use(params);
 const [connection,setConnection]=useState<{endpoint:string;token:string}|null>(null);
 const [control,setControl]=useState(false);
 const [controlActive,setControlActive]=useState(false);
 const [fullscreen,setFullscreen]=useState(false);
 const [toaster]=useState(()=>createToaster());
 const release=useCallback((message:string)=>{setControl(false);setControlActive(false);toaster.error(message);},[toaster]);
 const handleControlState=useCallback((active:boolean)=>{setControlActive(active);},[]);
 useEffect(()=>{
  const p=new URLSearchParams(location.hash.slice(1));
  const endpoint=p.get('endpoint'),token=p.get('token');
  if(endpoint&&token){try{setConnection({endpoint:configuredOrigin(endpoint),token});}catch(error){toaster.error((error as Error).message);}}
 },[toaster]);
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
 return <main className="viewer"><Toolbar className="viewer-toolbar" aria-label="Viewer"><strong>▣ Tandivue</strong><span>{control?(controlActive?'Controlling':'Requesting control…'):'View only'}</span><ToolbarButton title="C" onClick={()=>setControl(v=>!v)}>{control?'Release control':'Request control'}</ToolbarButton><ToolbarButton title="F" onClick={toggleFullscreen}>{fullscreen?'Exit fullscreen':'Fullscreen'}</ToolbarButton></Toolbar><ToastRegion toaster={toaster} className="toast-region" aria-label="Viewer notifications">{()=><Toast className="toast"><ToastTitle/><ToastDescription/></Toast>}</ToastRegion>{connection?<Stream {...connection} id={id} control={control} hotkeys onControlState={handleControlState} onControlEnded={release} onHotkey={action=>{if(action==='fullscreen')toggleFullscreen();if(action==='exit-fullscreen'&&document.fullscreenElement)void document.exitFullscreen();if(action==='control')setControl(value=>!value);}}/>:<div className="empty"><h1>This link is incomplete</h1><p>Ask the host for the full share link, including its private fragment.</p></div>}</main>;
}
