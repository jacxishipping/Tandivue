export type LobbyGuest={id:string;name:string;requestedAt:number};
export type HostViewer={id:string;guestId?:string|null;name:string;controlling:boolean;isHost?:boolean};
export type HostSession={id:string|null;link?:string;paused?:boolean;control?:boolean;waitingRoom?:boolean;hostAdmissionToken?:string;expires?:number;viewers:HostViewer[];lobby?:LobbyGuest[]};
export type HostActionPayload=boolean|{control?:boolean;enabled?:boolean;guestId?:string;peerId?:string;waitingRoom?:boolean};
export function createHostClient(options?:{fetch?:typeof fetch;timeout?:number;pairUrl?:string}):{connect(endpoint:string,secret:string):Promise<HostSession>;pair(bridgeEndpoint:string,code:string):Promise<HostSession>;request(action?:string,controlOrPayload?:HostActionPayload,options?:{background?:boolean}):Promise<HostSession|null>;cancel():void};
