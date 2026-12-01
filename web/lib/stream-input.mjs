import {encodeInput} from 'screen-relay/protocol';

const BUTTON_MAP={0:1,1:2,2:3};
const WHEEL_LINES_PER_NOTCH=3;
const WHEEL_PIXELS_PER_NOTCH=100;

export function encodeStreamInput(event,generation){
 // Stream-owned input uses sequence zero; numbered replies belong to /control.
 return encodeInput(event,generation,0);
}

export function mouseButton(button){
 return Object.hasOwn(BUTTON_MAP,button)?BUTTON_MAP[button]:null;
}

export function normalizePoint(clientX,clientY,rect){
 if(!rect||!(rect.width>0)||!(rect.height>0))return null;
 return {
  x:Math.min(1,Math.max(0,(clientX-rect.left)/rect.width)),
  y:Math.min(1,Math.max(0,(clientY-rect.top)/rect.height))
 };
}

export function parseCredentialMessage(text){
 try{
  const parsed=JSON.parse(text);
  return parsed&&typeof parsed==='object'&&typeof parsed.credential==='string'&&parsed.credential.length>0?parsed.credential:null;
 }catch{
  return null;
 }
}

function wheelNotches(event,axis){
 const legacy=axis?event.wheelDeltaX:event.wheelDeltaY;
 if(typeof legacy==='number'&&legacy!==0)return -legacy/120;
 const delta=axis?event.deltaX:event.deltaY;
 if(event.deltaMode===1)return delta/WHEEL_LINES_PER_NOTCH;
 if(event.deltaMode===2)return delta;
 return delta/WHEEL_PIXELS_PER_NOTCH;
}

export function createWheelAccumulator(){
 const remainder=[0,0];
 return {
  consume(event){
   const events=[];
   for(const axis of [0,1]){
    const raw=axis?event.deltaX:event.deltaY;
    if(!raw)continue;
    const notches=wheelNotches(event,axis);
    if(!Number.isFinite(notches)||notches===0)continue;
    if(Math.sign(notches)!==Math.sign(remainder[axis]))remainder[axis]=0;
    remainder[axis]+=notches;
    const whole=Math.trunc(remainder[axis]);
    if(!whole)continue;
    remainder[axis]-=whole;
    const delta=Math.max(-1200,Math.min(1200,whole*120));
    events.push({axis:axis?'horizontal':'vertical',delta});
   }
   return events;
  },
  reset(){remainder[0]=0;remainder[1]=0;}
 };
}

export function createInputState(){
 let buttons=0,modifiers=0;
 const heldKeys=new Set();
 function setModifier(code,down){
  if(code>=224&&code<=231){
   const bit=1<<(code-224);
   modifiers=down?(modifiers|bit):(modifiers&~bit);
  }
 }
 return {
  hasButtons(){return buttons!==0;},
  pointerMove(point){return {type:'pointerMove',x:point.x,y:point.y,buttons,modifiers};},
  buttonDown(domButton,point){
   const button=mouseButton(domButton);
   if(!button)return null;
   buttons|=1<<(button-1);
   return {type:'buttonDown',button,x:point.x,y:point.y,buttons,modifiers};
  },
  buttonUp(domButton,point){
   const button=mouseButton(domButton);
   if(!button)return null;
   buttons&=~(1<<(button-1));
   return {type:'buttonUp',button,x:point.x,y:point.y,buttons,modifiers};
  },
  wheel(axis,delta,point){return {type:'wheel',axis,delta,x:point.x,y:point.y,buttons,modifiers};},
  keyDown(code,repeat=false){
   if(!code||repeat||heldKeys.has(code))return null;
   heldKeys.add(code);
   setModifier(code,true);
   return {type:'keyDown',key:code,buttons,modifiers};
  },
  keyUp(code){
   if(!code||!heldKeys.delete(code))return null;
   setModifier(code,false);
   return {type:'keyUp',key:code,buttons,modifiers};
  },
  releaseAll(){
   buttons=0;
   modifiers=0;
   heldKeys.clear();
   return {type:'releaseAll'};
  }
 };
}

export function viewerWaitMs(receivedAt,now){
 if(typeof receivedAt!=='number'||typeof now!=='number')return 0;
 const wait=now-receivedAt;
 return Number.isFinite(wait)&&wait>0?Math.min(60000,wait):0;
}

export function classifyClose(code,opened,control){
 if(code===4002)return {reconnectViewOnly:false,retry:false,message:'Sharing is paused by the host.'};
 if(code===4004)return {reconnectViewOnly:false,retry:false,message:'This sharing session has ended or expired.'};
 if(code===4006)return {reconnectViewOnly:false,retry:false,message:'You were removed from this session by the host.'};
 if(control&&(!opened||code===4001||code===4005)){
  return {reconnectViewOnly:true,retry:false,message:'Control is unavailable or was revoked. Reconnecting in view-only mode.'};
 }
 if(code===4005)return {reconnectViewOnly:false,retry:false,message:'Host permissions changed. Reconnect to continue viewing.'};
 return {reconnectViewOnly:false,retry:true,message:'Connection closed. Sharing may be paused or expired.'};
}
