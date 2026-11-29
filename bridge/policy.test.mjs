import {test} from 'node:test';
import assert from 'node:assert/strict';
import {secret,equal,bearer,isExpired,canStream,IDLE_TIMEOUT_MS} from './policy.mjs';

test('credentials cannot bypass pause, expiry, or idle timeout',()=>{
 const token=secret();
 const s={token,expires:1_000_000,lastActive:100,paused:false};
 assert.equal(canStream(s,token,100,false),true);
 assert.equal(canStream(s,secret(),100,false),false);
 assert.equal(canStream(s,token,1_000_000,true),false);
 assert.equal(isExpired(s,false,100+IDLE_TIMEOUT_MS+1),true);
 assert.equal(canStream(s,token,100+IDLE_TIMEOUT_MS+1,false),false);
 assert.equal(canStream(s,token,100+IDLE_TIMEOUT_MS+1,true),true);
 s.paused=true;
 assert.equal(canStream(s,token,100,true),false);
 assert.equal(equal(undefined,token),false);
});

test('bearer requires an explicit Bearer prefix',()=>{
 assert.equal(bearer('Bearer secret-token'),'secret-token');
 assert.equal(bearer('secret-token'),undefined);
 assert.equal(bearer('Basic secret-token'),undefined);
 assert.equal(bearer(undefined),undefined);
});
