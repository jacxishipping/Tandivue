import {randomBytes,timingSafeEqual} from 'node:crypto';
export const secret=()=>randomBytes(32).toString('hex');
export function equal(a,b){return typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));}
export function canStream(s,token,now=Date.now()){return !!s&&equal(token,s.token)&&!s.paused&&now<s.expires;}
