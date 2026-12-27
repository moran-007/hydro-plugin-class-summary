import {ContestModel,TrainingModel,UserModel,PERM,Types} from 'hydrooj';
import type {SummaryKind} from './summary-kinds';
export interface SelectedActivity {id:string;kind:SummaryKind;title:string;beginAt?:Date;endAt?:Date;pids:number[]}
const objectId=(id:string)=>{
 const parser=Array.isArray((Types as any).ObjectId)?(Types as any).ObjectId[0]:(Types as any).ObjectId;
 if(typeof parser!=='function')throw new Error('当前 Hydro 运行时无法校验活动 ID');
 return parser(id);
};
export async function listSelectableActivities(handler:any,domainId:string,kind:SummaryKind,q='',id=''):Promise<SelectedActivity[]>{
 if(kind==='classroom')return [];
 const query:any={};
 if(id){if(!/^[a-f\d]{24}$/i.test(id))throw new Error('活动选择无效');query.docId=objectId(id);}
 else if(q)query.title={$regex:new RegExp(q.slice(0,80).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i')};
 if(kind!=='training'){
  const rules=Object.keys(ContestModel.RULES).filter(rule=>!ContestModel.RULES[rule].hidden&&rule!=='homework');
  query.rule=kind==='homework'?'homework':{$in:rules};
  if(!handler.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)){
   const groups=(await UserModel.listGroup(domainId,handler.user._id)).map((g:any)=>g.name);
   query.$or=[{owner:handler.user._id},{maintainer:handler.user._id},{assign:{$in:groups}},{assign:{$size:0}}];
  }
 }
 if(handler.ctx?.parallel)await handler.ctx.parallel(kind==='training'?'training/list':'contest/list',query,handler);
 const model=kind==='training'?TrainingModel:ContestModel;
 const rows=await model.getMulti(domainId,query).sort(kind==='training'?{pin:-1,_id:-1}:{endAt:-1,_id:-1}).limit(id?1:100).toArray();
 return rows.map((r:any)=>({id:String(r.docId),kind,title:String(r.title||'未命名活动').slice(0,200),beginAt:r.beginAt?new Date(r.beginAt):undefined,endAt:r.endAt?new Date(r.endAt):undefined,
  pids:[...new Set<number>((kind==='training'?TrainingModel.getPids(r.dag||[]):r.pids||[]).map(Number).filter((pid:number)=>Number.isSafeInteger(pid)&&pid>0))]}));
}
