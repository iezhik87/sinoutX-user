import { create } from 'zustand'

type Focus = {projectId:string; key:string; title:string}
export const useStudioStore=create<{openChat?:()=>void;
  pendingChat?:{token:string;projectId:string;text:string;projectResume:boolean};
  focus?:Focus;setFocus:(focus?:Focus)=>void}>(set=>({
  setFocus:focus=>set({focus}),
}))
