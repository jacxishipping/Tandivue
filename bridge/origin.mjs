export function configuredOrigin(value,name='Gateway URL'){
 let url;
 try { url=new URL(value); } catch { throw Error(`${name} must be a valid HTTP(S) origin`); }
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error(`${name} must be an HTTP(S) origin without credentials or paths`);
 const hostname=url.hostname.replace(/\.$/,'');
 const loopback=hostname==='localhost'||hostname.endsWith('.localhost')||hostname==='[::1]'||/^127(?:\.\d{1,3}){3}$/.test(hostname);
 if(url.protocol==='http:'&&!loopback)throw Error(`${name} must use HTTPS outside localhost`);
 return url.origin;
}
