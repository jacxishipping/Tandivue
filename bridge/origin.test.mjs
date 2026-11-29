import {test} from 'node:test';
import assert from 'node:assert/strict';
import {configuredOrigin} from './origin.mjs';

for(const value of ['http://localhost:3000/','http://127.0.0.1:8090/','http://127.0.0.2/','http://[::1]:8090/','http://relay.localhost/','https://remote.example/']){
 test(`accepts and normalizes ${value}`,()=>assert.equal(configuredOrigin(value),new URL(value).origin));
}
for(const value of ['http://remote.example','http://192.168.1.10','http://127.attacker.example','http://localhost.attacker.example','http://notlocalhost','ftp://localhost','https://user:secret@remote.example','https://remote.example/path','https://remote.example?query=1','https://remote.example#fragment','not a URL']){
 test(`rejects unsafe origin ${value}`,()=>assert.throws(()=>configuredOrigin(value)));
}
