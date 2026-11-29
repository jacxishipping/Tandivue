import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeInput,HID_KEYS} from 'screen-relay/protocol';
import {classifyClose,createInputState,createWheelAccumulator,encodeStreamInput,mouseButton,normalizePoint,parseCredentialMessage,viewerWaitMs} from '../web/lib/stream-input.mjs';

test('stream input uses the zero sequence required by screen-relay take streams',()=>{
 const message=encodeStreamInput({type:'pointerMove',x:0.25,y:0.75},7);
 assert.equal(new DataView(message.buffer).getUint8(5),3);
 assert.equal(new DataView(message.buffer).getUint32(8),7);
 assert.equal(new DataView(message.buffer).getUint32(12),0);
});

test('mouseButton maps only primary, middle, and secondary buttons',()=>{
 assert.equal(mouseButton(0),1);
 assert.equal(mouseButton(1),2);
 assert.equal(mouseButton(2),3);
 assert.equal(mouseButton(3),null);
 assert.equal(mouseButton(4),null);
 assert.equal(mouseButton(-1),null);
});

test('normalizePoint clamps coordinates and rejects empty rects',()=>{
 assert.deepEqual(normalizePoint(150,75,{left:50,top:25,width:200,height:100}),{x:0.5,y:0.5});
 assert.deepEqual(normalizePoint(-10,500,{left:0,top:0,width:100,height:100}),{x:0,y:1});
 assert.equal(normalizePoint(10,10,{left:0,top:0,width:0,height:100}),null);
 assert.equal(normalizePoint(10,10,null),null);
});

test('parseCredentialMessage extracts only valid string credentials',()=>{
 assert.equal(parseCredentialMessage(JSON.stringify({credential:'abc123'})),'abc123');
 assert.equal(parseCredentialMessage(JSON.stringify({credential:''})),null);
 assert.equal(parseCredentialMessage(JSON.stringify({other:true})),null);
 assert.equal(parseCredentialMessage('not-json'),null);
});

test('wheel accumulator matches screen-relay sign convention and accumulates fractional deltas',()=>{
 const acc=createWheelAccumulator();
 // Scrolling down (positive deltaY) produces positive +120 delta
 assert.deepEqual(acc.consume({deltaX:0,deltaY:100,deltaMode:0}),[{axis:'vertical',delta:120}]);
 // Scrolling up (negative deltaY) produces negative -120 delta
 assert.deepEqual(acc.consume({deltaX:0,deltaY:-100,deltaMode:0}),[{axis:'vertical',delta:-120}]);
 // Trackpad fractional accumulation
 assert.deepEqual(acc.consume({deltaX:0,deltaY:60,deltaMode:0}),[]);
 assert.deepEqual(acc.consume({deltaX:0,deltaY:60,deltaMode:0}),[{axis:'vertical',delta:120}]);
 // Horizontal right scrolling (positive deltaX) -> positive +120
 assert.deepEqual(acc.consume({deltaX:100,deltaY:0,deltaMode:0}),[{axis:'horizontal',delta:120}]);
 // Clamping to +/-1200 multiple of 120
 assert.deepEqual(acc.consume({deltaX:0,deltaY:5000,deltaMode:0}),[{axis:'vertical',delta:1200}]);
});

test('input state tracks buttons, modifiers, ignores repeats, and encodes valid protocol frames',()=>{
 const state=createInputState();
 const pt={x:0.25,y:0.75};
 assert.equal(state.buttonDown(3,pt),null);
 const down=state.buttonDown(0,pt);
 assert.equal(down.buttons,1);
 assert.ok(encodeInput(down,1,1).byteLength===36);
 const ctrl=state.keyDown(HID_KEYS.ControlLeft,false);
 assert.equal(ctrl.modifiers,1);
 assert.equal(state.keyDown(HID_KEYS.ControlLeft,true),null);
 const move=state.pointerMove(pt);
 assert.equal(move.buttons,1);
 assert.equal(move.modifiers,1);
 assert.ok(encodeInput(move,1,2).byteLength===36);
 const up=state.buttonUp(0,pt);
 assert.equal(up.buttons,0);
 assert.equal(state.hasButtons(),false);
 const release=state.releaseAll();
 assert.deepEqual(release,{type:'releaseAll'});
 assert.ok(encodeInput(release,1,3).byteLength===36);
});

test('classifyClose distinguishes pause and end from control revocation',()=>{
 assert.equal(classifyClose(4002,true,true).reconnectViewOnly,false);
 assert.equal(classifyClose(4002,true,true).retry,false);
 assert.equal(classifyClose(4004,true,true).reconnectViewOnly,false);
 assert.equal(classifyClose(4004,true,false).retry,false);
 assert.equal(classifyClose(4005,true,true).reconnectViewOnly,true);
 assert.equal(classifyClose(4001,true,true).reconnectViewOnly,true);
 assert.equal(classifyClose(1006,false,true).reconnectViewOnly,true);
 assert.equal(classifyClose(4005,true,false).reconnectViewOnly,false);
 assert.equal(classifyClose(4005,true,false).retry,false);
 assert.equal(classifyClose(1006,true,false).retry,true);
 assert.equal(classifyClose(1013,true,false).retry,true);
});

test('viewer wait is the time a frame spent before it was acknowledged',()=>{
 assert.equal(viewerWaitMs(1000,1000),0);
 assert.equal(viewerWaitMs(1000,1125),125);
 assert.equal(viewerWaitMs(1000,1000-5),0);
 assert.equal(viewerWaitMs(0,120000),60000);
 assert.equal(viewerWaitMs(undefined,10),0);
});
