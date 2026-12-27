'use client';
import {createHostClient} from '../lib/host-client.mjs';import type {HostActionPayload,HostSession} from '../lib/host-client.mjs';
import {useEffect,useRef,useState} from 'react';import {Monitor,ArrowUpRight,Link2,Copy,ShieldCheck,Users,Command,Settings,Play,Pause,Square,Check,Radio,PanelLeft,ExternalLink,Eye,EyeOff,Lock,X,Paperclip,Calendar,Clock} from 'lucide-react';import {QRCodeSVG} from 'qrcode.react';import {AlertDialog,AlertDialogBackdrop,AlertDialogClose,AlertDialogContent,AlertDialogDescription,AlertDialogTitle,AlertDialogTrigger} from '@ui-sdk/react/alert-dialog';import {Avatar,AvatarFallback} from '@ui-sdk/react/avatar';import {Button} from '@ui-sdk/react/button';import {Field,FieldDescription,FieldLabel} from '@ui-sdk/react/field';import {Input} from '@ui-sdk/react/input';import {PasswordInput,PasswordInputControl,PasswordInputToggle} from '@ui-sdk/react/password-input';import {Separator} from '@ui-sdk/react/separator';import {Switch,SwitchThumb} from '@ui-sdk/react/switch';import {Tabs,TabsList,TabsPanel,TabsTab} from '@ui-sdk/react/tabs';import {Toast,ToastDescription,ToastRegion,ToastTitle,createToaster} from '@ui-sdk/react/toast';import {Toolbar,ToolbarButton} from '@ui-sdk/react/toolbar';import {Tooltip,TooltipContent,TooltipTrigger} from '@ui-sdk/react/tooltip';import {Stream} from '../components/stream';import {MeetingsPanel} from '../components/meetings-panel';import {HistoryPanel} from '../components/history-panel';
import {formatElapsed,formatStreamStats} from '../lib/stream-stats.mjs';
type Session=HostSession;
export default function Dashboard(){const [session,setSession]=useState<Session>({id:null,viewers:[],lobby:[],files:[]}),[endpoint,setEndpoint]=useState('https://tandivue-edge.onrender.com'),[secret,setSecret]=useState(''),[pairing,setPairing]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false),[tab,setTab]=useState('Overview'),[connected,setConnected]=useState(false);
const client=useRef<ReturnType<typeof createHostClient>|null>(null),revision=useRef(0),commandPending=useRef(false),pollFailures=useRef(0),[toaster]=useState(()=>createToaster()),[liveStats,setLiveStats]=useState(''),[elapsed,setElapsed]=useState('0:00'),[allowControl,setAllowControl]=useState(false),[waitingRoom,setWaitingRoom]=useState(false),[allowFiles,setAllowFiles]=useState(true);
const allowControlRef=useRef(false),waitingRoomRef=useRef(false),allowFilesRef=useRef(true),seenLobbyIds=useRef(new Set<string>());
if(!client.current)client.current=createHostClient({pairUrl:'/api/pair'});
function resetConnection(){revision.current++;client.current!.cancel();commandPending.current=false;pollFailures.current=0;seenLobbyIds.current.clear();setConnected(false);setSession({id:null,viewers:[],lobby:[],files:[]});setBusy(false);setCopied(false);setError('');}
async function request(action?:string,payload?:HostActionPayload,background=false){
 if(!connected&&action){setTab('Connection settings');return;}
 if(!background&&commandPending.current)return;
 const current=revision.current;
 if(!background){commandPending.current=true;setBusy(true);setError('');}
 try{
  const body=action==='start'&&payload===undefined?{waitingRoom:waitingRoomRef.current,allowFiles:allowFilesRef.current}:payload;
  const data=connected?await client.current!.request(action,body,{background}):await client.current!.connect(endpoint,secret);
  if(current!==revision.current||!data)return;
  pollFailures.current=0;
  const pendingLobby=data.lobby||[];
  for(const guest of pendingLobby){
   if(!seenLobbyIds.current.has(guest.id)){
    seenLobbyIds.current.add(guest.id);
    toaster.info(`${guest.name} is waiting to join`);
   }
  }
  const activeIds=new Set(pendingLobby.map(g=>g.id));
  for(const id of [...seenLobbyIds.current])if(!activeIds.has(id))seenLobbyIds.current.delete(id);
  setSession(data);setConnected(true);if(!connected)setTab('Overview');setError('');
  if(action==='start'&&allowControlRef.current&&data&&!data.control){commandPending.current=false;await request('permission',true);}
 }catch(error){
  if(current!==revision.current||(error as Error).name==='AbortError')return;
  const status=(error as {status?:number}).status;
  const authRejected=status===401||status===403;
  const recoverableCommandError=connected&&!background&&typeof status==='number'&&!authRejected;
  if(recoverableCommandError){
   setError((error as Error).message);
   return;
  }
  if(background&&!authRejected&&++pollFailures.current<2)return;
  client.current!.cancel();pollFailures.current=0;seenLobbyIds.current.clear();setConnected(false);setSession({id:null,viewers:[],lobby:[]});setTab('Connection settings');
  setError((error as Error).message+(typeof status==='number'?'':' · Check that the Windows host and gateway are running.'));
 }finally{if(!background&&current===revision.current){commandPending.current=false;setBusy(false);}}
}
useEffect(()=>{if(!connected)return;const timer=setInterval(()=>{void request(undefined,undefined,true);},5000);return()=>clearInterval(timer);},[connected]);
async function pairWithCode(raw:string){
 if(busy)return;
 const current=revision.current;
 commandPending.current=true;setBusy(true);setError('');
 try{
  resetConnection();
  const data=await client.current!.pair(endpoint,raw);
  if(current!==revision.current||!data)return;
  pollFailures.current=0;setSession(data);setConnected(true);setTab('Overview');setError('');
  toaster.success('Dashboard linked to your Windows host');
 }catch(error){
  if(current===revision.current)setError((error as Error).message);
 }finally{if(current===revision.current){commandPending.current=false;setBusy(false);}}
}
useEffect(()=>{
 const code=new URLSearchParams(window.location.search).get('pair');
 if(code){setPairing(code);void pairWithCode(code);}
},[]);
useEffect(()=>()=>client.current?.cancel(),[]);
useEffect(()=>{
 if(!session.id){setElapsed('0:00');setLiveStats('');return;}
 const start=Date.now();
 setElapsed('0:00');
 const timer=setInterval(()=>setElapsed(formatElapsed(Date.now()-start)),1000);
 return()=>clearInterval(timer);
},[session.id]);
useEffect(()=>()=>toaster.dismiss(),[toaster]);
const conn=session.link?new URLSearchParams(session.link.split('#')[1]):null;
async function copy(){try{await navigator.clipboard.writeText(session.link!);setCopied(true);toaster.success('Link copied');setTimeout(()=>setCopied(false),2000);}catch{setError('Clipboard unavailable. Select and copy the link below.');}}
async function setGuestControl(checked:boolean){
 setAllowControl(checked);allowControlRef.current=checked;
 if(session.id){await request('permission',checked);return;}
 if(!checked){setError('');return;}
 if(connected){setError('');await request('start');return;}
 setError('Control is on. Connect the Windows host, then start sharing, and a guest can take the screen.');
 setTab('Connection settings');
}
async function setWaitingRoomEnabled(checked:boolean){
 setWaitingRoom(checked);waitingRoomRef.current=checked;
 if(session.id){await request('waitingRoom',{enabled:checked});return;}
 setError('');
}
async function setFilesEnabled(checked:boolean){
 setAllowFiles(checked);allowFilesRef.current=checked;
 if(session.id){await request('files',{enabled:checked});return;}
 setError('');
}
const controlOn=session.id?!!session.control:allowControl;
const waitingRoomOn=session.id?!!session.waitingRoom:waitingRoom;
const filesOn=session.id?(session.allowFiles!==false):allowFiles;
const lobbyGuests=session.lobby||[];
const sharedFiles=session.files||[];
return <Tabs className="app-shell" orientation="vertical" value={tab} onValueChange={value=>{if(value)setTab(value);}}><aside className="sidebar"><a className="brand" href="/"><span className="brand-icon"><Monitor size={19}/></span>Tandivue<span className="beta">beta</span></a><div className="workspace"><Avatar className="avatar" aria-label="Personal workspace"><AvatarFallback>P</AvatarFallback></Avatar><div>Personal workspace<small>Local desktop</small></div><span className="workspace-arrow">⌄</span></div><small className="nav-label">Workspace</small><TabsList className="workspace-nav" aria-label="Workspace"><TabsTab className="nav" value="Overview"><PanelLeft size={17}/>Overview</TabsTab><TabsTab className="nav" value="Meetings"><Calendar size={17}/>Meetings</TabsTab><TabsTab className="nav" value="History"><Clock size={17}/>History</TabsTab><TabsTab className="nav" value="Connection settings"><Settings size={17}/>Connection settings</TabsTab></TabsList><div className="sidebar-bottom"><div className="native-note"><Monitor size={22}/><h3>Made for your desktop.</h3><p>Share your Windows screen with one click.</p><a href="#host-setup" onClick={()=>setTab('Connection settings')}>Set up Windows host <ArrowUpRight size={14}/></a></div><div className="profile"><Avatar className="avatar small" aria-label="Your workspace"><AvatarFallback>Y</AvatarFallback></Avatar><div>Your workspace<small>Personal plan</small></div><span className="online-dot"/></div></div></aside><main className="main"><header><span>Workspace <span className="slash">/</span> <strong>{tab}</strong></span><a href="https://github.com/vercel-labs/screen-relay" target="_blank" rel="noreferrer">Documentation <ArrowUpRight size={14}/></a></header><div className="content">{error&&<div role="alert" className="error">{error}</div>}
<TabsPanel value="Meetings"><MeetingsPanel gatewayOrigin={endpoint} connected={connected} busy={busy} onStartMeeting={async meetingId=>{await request('start',{meetingId});setTab('Overview');}} onNotify={msg=>toaster.success(msg)}/></TabsPanel>
<TabsPanel value="History"><HistoryPanel gatewayOrigin={endpoint}/></TabsPanel>
<TabsPanel value="Connection settings"><section className="attach" id="host-setup"><div><h3>Connect your Windows host</h3><p>Start sharing in the native app, then enter the <strong>pairing code</strong> shown there (or open <em>Open dashboard</em> on Windows). Pairing lets this browser see and, if you allow it, control that desktop. The host key stays in memory only when you connect manually.</p></div><Field className="host-field" name="pairing"><FieldLabel>Pairing code</FieldLabel><Input autoComplete="off" placeholder="XXXX-XXXX" value={pairing} onValueChange={value=>{setPairing(value);}}/></Field><Button className="primary" disabled={busy||!pairing.trim()} onClick={()=>void pairWithCode(pairing)}>{busy?'Connecting…':'Connect with code'}</Button><Separator className="divider"/><p className="hint">Advanced: gateway URL and host key from Connection settings on Windows.</p><Field className="host-field" name="gateway"><FieldLabel>Gateway URL</FieldLabel><Input value={endpoint} onValueChange={value=>{if(value===endpoint)return;resetConnection();setEndpoint(value);}}/></Field><Field className="host-field" name="host-key"><FieldLabel>Host key</FieldLabel><PasswordInput className="password-field" autoComplete="off" value={secret} onValueChange={value=>{if(value===secret)return;resetConnection();setSecret(value);}}><PasswordInputControl/><PasswordInputToggle aria-label="Show host key">{state=>state.visible?<EyeOff size={14}/>:<Eye size={14}/>}</PasswordInputToggle></PasswordInput></Field><Button disabled={busy} onClick={()=>request()}>{busy?'Connecting…':'Connect with host key'}</Button><Button onClick={()=>setTab('Overview')}>Close</Button></section></TabsPanel><TabsPanel value="Overview"><div className="page-heading"><div><div className="eyebrow"><span className="online-dot"/> Your desktop, together</div><h1>Share a little screen time.</h1><p>A direct connection to your desktop. No installs for your guests.</p></div><Button className="primary" disabled={busy} onClick={()=>request('start')}><Radio size={17}/>{busy?'Connecting…':session.id?'New session':'Start sharing'}<span>↗</span></Button></div>
<div className="dashboard-grid"><section className="desktop-panel"><div className="panel-head"><span><Monitor size={16}/> Your desktop</span><span className="status-chip"><span className={session.id?'online-dot':'offline-dot'}/>{session.id?(session.paused?'Paused':'Sharing live'):'Not sharing'}</span></div><div className="desktop-stage">{session.id&&!session.paused&&conn?<Stream endpoint={conn.get('endpoint')!} token={conn.get('token')!} id={session.id} admissionToken={session.hostAdmissionToken} cloudRecordingEnabled onStats={stats=>setLiveStats(formatStreamStats(stats))}/>:<div className="empty"><div className="monitor-illustration"><Monitor size={52} strokeWidth={1}/><span className="illustration-badge"><Link2 size={17}/></span></div><h2>{session.paused?'Take your time.':'A space to work together.'}</h2><p>{session.paused?'Your guests cannot see your desktop while sharing is paused.':'Start a session to share your desktop with a teammate, a friend, or someone who can help.'}</p><Button disabled={busy} className="stage-button" onClick={()=>request(session.paused?'pause':'start')}><Play size={14}/>{session.paused?'Resume sharing':'Share your screen'}<ArrowUpRight size={15}/></Button><small>Windows host required · Guests join in a browser</small></div>}</div><div className="desktop-footer"><span><span className="online-dot"/> {session.id?`${session.paused?'Paused':'Secure session'} · ${elapsed} in this tab`:'Ready when you are'}</span><span>{session.id&&!session.paused&&liveStats?liveStats:<>H.264 <span className="dot-separator">·</span> Adaptive quality</>}</span></div></section>
<section className="session-panel"><div className="panel-head"><span>Session details</span><ShieldCheck size={16}/></div><div className="session-body"><div className="label-row"><h3>Invite someone</h3><span>Private link</span></div><p>Good work starts with a shared view.</p><div className="share-link"><Link2 size={15}/><Input aria-label="Share link" readOnly value={session.link||'Your link will appear here'}/><Tooltip><TooltipTrigger disabled={!session.link} aria-label="Copy share link" onClick={copy}>{copied?<Check size={16}/>:<Copy size={16}/>}</TooltipTrigger><TooltipContent className="hint">Copy share link</TooltipContent></Tooltip></div>{session.link?<div className="qr-row"><QRCodeSVG value={session.link} size={70} bgColor="#ffffff" fgColor="#101214" marginSize={2}/><small>Scan to join<br/>Keep this link private.</small></div>:<div className="link-placeholder"><ShieldCheck size={17}/><span>Only people with your link can join.</span></div>}<Separator className="divider"/><h3>Guest permissions</h3><Field className="permission"><span className="permission-icon"><ShieldCheck size={18}/></span><span className="permission-copy"><FieldLabel>{controlOn?'Control allowed':'View only'}</FieldLabel><FieldDescription>{controlOn?(session.id?'One guest controls at a time':'Saved. Start sharing so a guest can take control.'):'Guests can watch your screen'}</FieldDescription></span><Switch className="switch-track" checked={controlOn} disabled={busy} onCheckedChange={checked=>{void setGuestControl(checked);}}><SwitchThumb className="switch-thumb"/></Switch></Field><Field className="permission"><span className="permission-icon"><Lock size={18}/></span><span className="permission-copy"><FieldLabel>Waiting room</FieldLabel><FieldDescription>{waitingRoomOn?(session.id?'Approve guests before they view':'Saved. Guests wait for approval.'):'Guests with the link join directly'}</FieldDescription></span><Switch className="switch-track" checked={waitingRoomOn} disabled={busy} onCheckedChange={checked=>{void setWaitingRoomEnabled(checked);}}><SwitchThumb className="switch-thumb"/></Switch></Field><Field className="permission"><span className="permission-icon"><Paperclip size={18}/></span><span className="permission-copy"><FieldLabel>File sharing</FieldLabel><FieldDescription>{filesOn?(session.id?'Participants can upload and download files':'Saved. File transfer enabled.'):'File uploads are disabled'}</FieldDescription></span><Switch className="switch-track" checked={filesOn} disabled={busy} onCheckedChange={checked=>{void setFilesEnabled(checked);}}><SwitchThumb className="switch-thumb"/></Switch></Field>{sharedFiles.length>0&&<><Separator className="divider"/><div className="label-row"><h3>Shared files</h3><span className="count">{sharedFiles.length}</span></div><div className="lobby-list">{sharedFiles.map(f=><div className="lobby-item" key={f.id}><span title={f.name}>{f.name}<small>{f.uploaderName}</small></span><Button className="btn-compact danger" aria-label={`Delete ${f.name}`} disabled={busy} onClick={()=>void request('deleteFile',{fileId:f.id})}><X size={13}/></Button></div>)}</div></>}{lobbyGuests.length>0&&<><Separator className="divider"/><div className="label-row"><h3>Waiting to join</h3><span className="count">{lobbyGuests.length}</span></div><div className="lobby-list">{lobbyGuests.map(g=><div className="lobby-item" key={g.id}><span>{g.name}<small>Waiting for approval</small></span><div className="lobby-actions"><Button className="btn-compact btn-admit" disabled={busy} onClick={()=>void request('admit',{guestId:g.id})}>Admit</Button><Button className="btn-compact danger" disabled={busy} onClick={()=>void request('deny',{guestId:g.id})}>Deny</Button></div></div>)}</div></>}<Separator className="divider"/><div className="label-row"><h3>Connected guests</h3><span className="count">{session.viewers.length}</span></div>{session.viewers.length?session.viewers.map(v=><div className="guest" key={v.id}><Avatar className="avatar small" aria-label={v.name}><AvatarFallback>{v.name.slice(0,1).toUpperCase()}</AvatarFallback></Avatar><span>{v.name}<small>{v.controlling?'Controlling':v.isHost?'Dashboard preview':'Watching'}</small></span>{!v.isHost&&<Button className="btn-compact guest-kick danger" aria-label={`Remove ${v.name}`} disabled={busy} onClick={()=>void request('kick',{guestId:v.guestId||v.id})}><X size={13}/></Button>}</div>):<div className="no-guests"><Users size={24} strokeWidth={1.4}/><p>A little quiet in here.</p><small>Your guests will appear when they join.</small></div>}<Toolbar className="session-actions" aria-label="Session"><ToolbarButton disabled={busy||!session.id} onClick={()=>request('pause')}>{session.paused?<Play size={14}/>:<Pause size={14}/>} {session.paused?'Resume':'Pause'}</ToolbarButton><AlertDialog><AlertDialogTrigger className="danger" disabled={busy||!session.id}><Square size={13}/> End session</AlertDialogTrigger><AlertDialogBackdrop className="dialog-backdrop"/><AlertDialogContent className="dialog"><AlertDialogTitle>End this session?</AlertDialogTitle><AlertDialogDescription>Guests will be disconnected, and this share link will stop working.</AlertDialogDescription><div className="dialog-actions"><AlertDialogClose>Cancel</AlertDialogClose><AlertDialogClose className="danger" value="confirm" action={()=>request('end')}>End session</AlertDialogClose></div></AlertDialogContent></AlertDialog></Toolbar></div></section></div>
<div className="benefits"><div><span className="benefit-icon"><Link2 size={19}/></span><h3>One link. You’re connected.</h3><p>Send a link. Your guests join right from their browser.</p></div><div><span className="benefit-icon"><Command size={19}/></span><h3>More than a shared screen.</h3><p>Pass control when you need an extra pair of hands.</p></div><div><span className="benefit-icon"><ShieldCheck size={19}/></span><h3>You’re always in charge.</h3><p>Pause, change permissions, or end a session anytime.</p></div></div><footer><span><span className="brand-mini">▣</span> Built for being in the same room, from anywhere.</span><span>Powered by screen-relay <ExternalLink size={12}/></span></footer></TabsPanel></div><ToastRegion toaster={toaster} className="toast-region" aria-label="Notifications">{()=><Toast className="toast"><ToastTitle/><ToastDescription/></Toast>}</ToastRegion></main></Tabs>}
