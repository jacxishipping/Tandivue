import {randomBytes,timingSafeEqual} from 'node:crypto';
export const IDLE_TIMEOUT_MS=15*60000;
export const secret=()=>randomBytes(32).toString('hex');
export function equal(a,b){return typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));}
export function bearer(header){return typeof header==='string'&&header.startsWith('Bearer ')?header.slice(7):undefined;}
export function isExpired(s,hasPeers=false,now=Date.now()){return !s||now>=s.expires||(!hasPeers&&typeof s.lastActive==='number'&&now-s.lastActive>IDLE_TIMEOUT_MS);}
export function canStream(s,token,now=Date.now(),hasPeers=true){return !!s&&!isExpired(s,hasPeers,now)&&equal(token,s.token)&&!s.paused;}
