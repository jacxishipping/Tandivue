'use client';
import {definePrimitive} from '@ui-sdk/core';
import {createParts} from '@ui-sdk/react/primitive';
const action=definePrimitive({name:'action',state:()=>({}),api:()=>({}),slots:slot=>({root:slot({attrs:()=>({type:'button'})})})});
const parts=createParts(action,{root:'button'});
export function Button(props:React.ButtonHTMLAttributes<HTMLButtonElement>){return <parts.Root {...props}/>}
