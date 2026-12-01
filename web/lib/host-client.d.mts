export type LobbyGuest={id:string;name:string;requestedAt:number};
export type SharedFile={id:string;name:string;size:number;mime:string;sha256:string;uploaderName:string;createdAt:number};
export type HostViewer={id:string;guestId?:string|null;name:string;controlling:boolean;isHost?:boolean};
export type HostSession={id:string|null;meetingId?:string|null;meetingTitle?:string|null;link?:string;paused?:boolean;control?:boolean;waitingRoom?:boolean;allowFiles?:boolean;hostAdmissionToken?:string;expires?:number;viewers:HostViewer[];lobby?:LobbyGuest[];files?:SharedFile[]};
export type HostActionPayload=boolean|{control?:boolean;enabled?:boolean;guestId?:string;peerId?:string;fileId?:string;meetingId?:string;waitingRoom?:boolean;allowFiles?:boolean};
export function createHostClient(options?:{fetch?:typeof fetch;timeout?:number;pairUrl?:string}):{connect(endpoint:string,secret:string):Promise<HostSession>;pair(bridgeEndpoint:string,code:string):Promise<HostSession>;request(action?:string,controlOrPayload?:HostActionPayload,options?:{background?:boolean}):Promise<HostSession|null>;cancel():void};
