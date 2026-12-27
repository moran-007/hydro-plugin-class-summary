import type { ActivitySourceFilters } from './types';
export type SummaryKind='classroom'|'homework'|'contest'|'training';
export const SUMMARY_KINDS = {
 classroom:{label:'课堂总结',cardTitle:'编程课堂学习反馈',profileId:'institution-parent-default',instructions:'围绕所选课堂时段的实际提交、代码和教师观察进行反馈。'},
 homework:{label:'作业总结',cardTitle:'编程作业学习反馈',profileId:'institution-homework-default',instructions:'这是作业总结。重点分析实际尝试和完成的作业题、反复错误、代码改进与后续巩固。没有完整布置题单、截止时间及要求时，不推断漏交、迟交或作业整体完成率；不虚构课堂表现。'},
 contest:{label:'比赛总结',cardTitle:'编程比赛复盘反馈',profileId:'institution-contest-default',instructions:'这是比赛或考试复盘。结合真实提交时间、题目完成轨迹、错误修改与源代码分析解题过程。没有排名或全场数据时不推断名次、获奖、总分和胜负；不把提交间隔当作思考时间或情绪状态。'},
 training:{label:'训练总结',cardTitle:'编程训练学习反馈',profileId:'institution-training-default',instructions:'这是所选训练题目范围的总结。依据指定时间内训练题目的普通提交进行分析，Hydro 提交没有训练入口标识，因此不能证明每次提交都从该训练入口发起。只描述有记录的练习和代码，不推断整个训练已完成。'},
} as const;
export function summaryKind(value:unknown):SummaryKind {return value==='homework'||value==='contest'||value==='training'?value:'classroom';}
export function kindSources(kind:SummaryKind,filters:ActivitySourceFilters):ActivitySourceFilters {
 if(kind==='classroom')return {...filters};
 return {problem:false,training:kind==='training'&&filters.training,remediation:false,homework:kind==='homework'&&filters.homework,contest:kind==='contest'&&filters.contest,exam:kind==='contest'&&filters.exam};
}
export function activityIds(value:unknown):string[]{const ids=[...new Set(String(value||'').split(/[\s,，]+/).filter(Boolean).map(s=>s.toLowerCase()))];if(ids.length>20||ids.some(s=>!/^[a-f\d]{24}$/.test(s)))throw new Error('活动 ID 应为活动网址中的 24 位 ID，最多 20 个，用逗号分隔');return ids;}
