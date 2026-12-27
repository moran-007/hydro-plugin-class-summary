import { buildGroundedReportFacts, humanizeProblemReferences } from './report';
import { manualKnowledgeText } from './knowledge';
import { reportKnowledgeRows } from './report-knowledge';
import { linkifyProblemTitles, safeProblemUrl, type ProblemTextSegment } from './problem-links';
import { DEFAULT_CARD_SLOGANS } from './page-settings';
import type { ReportRenderInput, ReportRender, KnowledgeMark, EvidenceRating } from './types';
import type { RecommendedProblem } from './recommendations';

export const CARD_SECTIONS = [
  { id: 'completion', label: '学习完成情况', icon: '✓' }, { id: 'knowledge', label: '当堂知识掌握', icon: '书' },
  { id: 'code', label: '代码习惯观察', icon: '</>' }, { id: 'weakness', label: '主要薄弱点', icon: '↗' },
  { id: 'teacher', label: '教师课堂点评', icon: '评' }, { id: 'advice', label: '后续学习建议', icon: '光' },
  { id: 'recommendations', label: '巩固练习推荐', icon: '题' },
] as const;
export const CARD_METRICS = [
  { id: 'attempted', label: '尝试题目', unit: '道' }, { id: 'solved', label: '完成题目', unit: '道' },
  { id: 'submissions', label: '提交次数', unit: '次' }, { id: 'wa', label: '答案错误', unit: '次' },
  { id: 'ce', label: '编译问题', unit: '次' }, { id: 'tle', label: '运行超时', unit: '次' },
] as const;
export interface FeedbackCard {
  knowledge: Array<KnowledgeMark & { source?: 'teacher'|'ai'; reason?: string; rids?: string[] }>;
  abilities?: EvidenceRating[];
  hasSyllabus?: boolean;
  logoData?: string;
  problems: Array<{ title: string; url?: string; solved: boolean; attempts: number }>;
  referenceProblems?: Array<{ title: string; url?: string }>;
  teacherProvided?: boolean;
  slogans?: string[];
  name: string; title: string; subtitle: string; note: string;
  metrics: Array<{ id: string; label: string; value: number; unit: string }>;
  sections: Array<{ id: string; title: string; icon: string; text: string }>;
}
const XML = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!));
export function cardContent(input: ReportRenderInput, name: string, subtitle: string, report?: ReportRender,
  recommended: Array<RecommendedProblem & { url: string }> = []): FeedbackCard {
  const grounded = buildGroundedReportFacts(input, report?.codeHabit, report?.knowledgeAssessment);
  const historicalProblems = (input.historicalCodeSamples || []).filter(sample => sample.problemTitle)
    .map(sample => ({ pid: sample.pid, title: sample.problemTitle!, sourceUrl: sample.problemUrl, tags: [], statementExcerpt: '' }));
  const visible = (s: string) => humanizeProblemReferences(s, [...(input.problemEvidence || []), ...historicalProblems]);
  const strip = (s: string) => visible(s).replace(/^[^：]{1,12}：/, '');
  const observations = input.observation;
  const values: Record<string, string> = { excellent: '很好', normal: '正常', average: '一般', needs_reminder: '需提醒',
    strong: '较强', some_hints: '少量提示', many_hints: '较多提示', independent: '独立排错', active: '积极', limited: '较少' };
  const teacher = visible([
    observations?.focus ? '专注情况：' + values[observations.focus] : '',
    observations?.independence ? '独立完成：' + values[observations.independence] : '',
    observations?.debugging ? '调试表现：' + values[observations.debugging] : '',
    observations?.participation ? '课堂参与：' + values[observations.participation] : '',
    observations?.note || '',
  ].filter(Boolean).join('；'));
  const automaticEvaluation = visible(report?.aiAssessment?.text || report?.knowledgeAssessment || grounded.summary);
  const manual = manualKnowledgeText(observations?.knowledge?.map(({ score: _score, ...mark }) => mark));
  const weakKnowledge = (report?.knowledgeRatings || []).filter(row => row.score <= 2)
    .map(row => `${row.topic}：${visible(row.reason)}`);
  const weakCodeHabits = String(report?.codeHabit || '').split(/[；;。\n]+/).map(item => item.trim())
    .filter(item => /(?:缺少|遗漏|不一致|不清晰|混用|重复|过长|硬编码|未检查|未处理|不规范|易错|需要改进|需要统一)/.test(item));
  const sourceWeakness = visible(report?.weaknessAssessment?.text || [...weakKnowledge, ...weakCodeHabits].join('；'));
  const texts: Record<string, string> = {
    completion: grounded.summary + (input.analysis.activities.length > 1 ? '\n' + input.analysis.activities.map(a => `${a.label}：尝试 ${a.attempted} 道，完成 ${a.solved} 道。`).join('\n') : ''),
    knowledge: manual ? `教师本堂标记：${manual}。仅描述当堂观察，长期掌握仍需后续验证。` : strip(grounded.knowledge),
    code: report ? strip(grounded.codeHabit) : '',
    weakness: visible(observations?.weakness || sourceWeakness),
    teacher:teacher || automaticEvaluation,
    advice: visible(report?.advice || report?.content.match(/后续需要[：:]\s*([^\n]+(?:\n(?!\n)[^\n]+)*)/)?.[1]?.trim() || strip(grounded.nextStep)),
    recommendations: recommended.map(problem => `${problem.topic} · ${problem.level}：《${problem.title}》（难度 ${problem.difficulty}/10）`).join('\n'),
  };
  const knowledge:FeedbackCard['knowledge']=reportKnowledgeRows(report && { ...report,
    codeEvidence: report.codeEvidence || (input.codeSamples || []).map(({code:_code,...sample})=>sample) }, input.knowledgeContext,
    observations?.knowledge ?? report?.teacherKnowledge).map(row=>({...row,note:visible(row.note||''),reason:visible(row.reason||'')}));
  const linked=Boolean(input.knowledgeContext?.syllabusId);
  const evidenceByPid=new Map((input.problemEvidence||[]).map(item=>[item.pid,item]));
  const problemMap=new Map<number,{title:string;url?:string;solved:boolean;attempts:number}>();
  for(const trace of input.analysis.problemTraces){
    const evidence=evidenceByPid.get(trace.pid),current=problemMap.get(trace.pid);
    const title=String(evidence?.title||'题目名称暂不可用').replace(/^题目\s*#?\d+$/,'题目名称暂不可用');
    problemMap.set(trace.pid,{title,url:evidence?.sourceUrl,solved:Boolean(current?.solved||trace.solved),attempts:(current?.attempts||0)+trace.attempts});
  }
  return { name, knowledge,hasSyllabus:linked,abilities:(report?.abilityRatings||[]).map(row=>({...row,reason:visible(row.reason)})),problems:[...problemMap.values()],
  referenceProblems:[...historicalProblems.map(problem=>({title:problem.title,url:problem.sourceUrl})),
    ...recommended.map(problem=>({title:problem.title,url:problem.url}))],teacherProvided:Boolean(teacher), title: '编程课堂学习反馈', subtitle, note:'当堂学习记录与课堂表现参考',
  metrics: CARD_METRICS.map(m => ({ ...m, value: input.analysis.facts[m.id] })),
  sections: CARD_SECTIONS.map(s => ({ id: s.id, title: s.id==='teacher'&&!teacher?'课堂学习评价':s.label, icon: s.icon, text: texts[s.id] })) };
}
export function wrapCardText(text: string, width: number, fontSize: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = ''; let used = 0;
    for (const char of Array.from(paragraph)) {
      const w = /[\u0000-\u007f]/.test(char) ? fontSize * 0.58 : fontSize;
      if (used + w > width && line) { lines.push(line); line = ''; used = 0; }
      line += char; used += w;
    }
    lines.push(line);
  }
  return lines;
}

function cardTextWidth(value: string, fontSize: number) {
  return Array.from(value).reduce((total, char) => total + (/[\u0000-\u007f]/.test(char) ? fontSize * 0.58 : fontSize), 0);
}

function wrapLinkedCardText(value: string, width: number, fontSize: number, problems: Array<{title:string;url?:string}>): ProblemTextSegment[][] {
  const result: ProblemTextSegment[][] = [[]];
  let used = 0;
  const nextLine = () => { if (result[result.length - 1].length) result.push([]); used = 0; };
  const append = (text: string, href?: string) => {
    const line = result[result.length - 1];
    const last = line[line.length - 1];
    if (last && last.href === href) last.text += text;
    else line.push({ text, ...(href ? { href } : {}) });
  };
  for (const segment of linkifyProblemTitles(value, problems)) {
    const segmentWidth = cardTextWidth(segment.text, fontSize);
    if (segment.href && segmentWidth <= width) {
      if (used && used + segmentWidth > width) nextLine();
      append(segment.text, segment.href); used += segmentWidth; continue;
    }
    for (const char of Array.from(segment.text)) {
      if (char === '\n') { nextLine(); continue; }
      const charWidth = cardTextWidth(char, fontSize);
      if (used + charWidth > width && used) nextLine();
      append(char, segment.href); used += charWidth;
    }
  }
  return result.filter(line => line.length);
}

function cardPoints(value: string) {
  const seen = new Set<string>();
  return value.split(/\r?\n|[；;]+/).map(item => item.trim()).filter((item) => {
    const key = item.replace(/[，。！？、：:\s]/g, '');
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  });
}

function publicEvidenceReason(value: string) {
  let removedScope = false;
  let text = String(value || '').trim();
  text = text.replace(/^(?:(?:从|基于)\s*)?(?:仅(?:有|凭)?\s*)?(?:(?:本次|当前|单次|单个|一份|少量)\s*)?(?:代码\s*)?样本(?:中|内|里|下|可见|显示|表明|来看|看来)?[\s，,:：]*/u, () => {
    removedScope = true;
    return '';
  });
  text = text.replace(/(?:^|[，,；;。])\s*(?:(?:长期|稳定)掌握)?(?:仍|还)?需(?:要)?(?:后续(?:题目|练习|课堂|提交)?|进一步)?(?:验证|观察)[^，,；;。]*/gu, '');
  const internalHint = /样本(?:数量)?(?:不足|有限|较少|太少)|(?:证据|依据|信息)(?:不足|有限)|暂无(?:足够|充分|可展示|可核验)|尚无足够|不足以判断|没有足够|不能据此判断|仅供(?:当堂)?参考|仍需后续(?:验证|观察)|需后续(?:验证|观察)|不代表长期|不能代表长期|只反映当堂/u;
  text = text.split(/[；;。]+/).map(part => part.trim()).filter(part => part && !internalHint.test(part)).join('；');
  if (removedScope && text && !/^(?:本堂|课堂|近期|代码)/u.test(text)) text = `本堂代码中${text}`;
  return text.replace(/^[，,:：；;\s]+|[，,:：；;\s]+$/g, '');
}

function knowledgePoint(row: FeedbackCard['knowledge'][number], ratings: 'none' | 'stars' | 'score') {
  const hasScore = Boolean(row.score && row.level !== 'not_observed');
  const rating = !hasScore || ratings === 'none' ? '' : ratings === 'stars'
    ? ` ${'★'.repeat(row.score!)}${'☆'.repeat(5-row.score!)}` : ` ${row.score} / 5 分`;
  const fallback = row.level === 'applied' ? '本堂练习中已有应用' : row.level === 'needs_practice' ? '本堂仍需巩固' : '本堂暂未评估';
  const reason = publicEvidenceReason(String(row.note || row.reason || '')) || fallback;
  return `${row.topic}${rating}：${reason.replace(/[。；;]+$/, '')}。`;
}

function knowledgeRowsForCard(rows: FeedbackCard['knowledge']) {
  const seenReasons=new Set<string>();
  return [...rows].sort((left,right)=>Number(right.source==='teacher')-Number(left.source==='teacher')||(left.score||9)-(right.score||9)).filter(row=>{
    const reason=publicEvidenceReason(String(row.note||row.reason||''));
    const key=reason.replace(/[，。！？、：:\s]/g,'');
    if(key&&seenReasons.has(key))return false;
    if(key)seenReasons.add(key);
    return true;
  }).slice(0,4);
}

export function cardFooterSlogan(card: Pick<FeedbackCard,'name'|'title'|'subtitle'|'metrics'|'sections'|'slogans'>) {
  const slogans=(card.slogans||[]).map(value=>String(value||'').trim()).filter(Boolean);
  const choices=slogans.length?slogans:DEFAULT_CARD_SLOGANS;
  const seed=[card.name,card.title,card.subtitle,...card.metrics.map(item=>`${item.id}:${item.value}`),...card.sections.map(item=>`${item.id}:${item.text}`)].join('\u0000');
  let hash=2166136261;
  for(const char of seed){hash^=char.codePointAt(0)!;hash=Math.imul(hash,16777619);}
  return choices[(hash>>>0)%choices.length];
}

export function renderFeedbackSvg(card: FeedbackCard, sections: string[], metrics: string[], options: { ratings?: 'none' | 'stars' | 'score'; radar?: boolean; radarTopics?: string[]; abilityRadar?: boolean; compact?: boolean } = {}) {
  const selectedSections = card.sections.filter(s => sections.includes(s.id));
  const selectedMetrics = card.metrics.filter(m => metrics.includes(m.id));
  const text = (x: number, y: number, value: string, size = 24, fill = '#173761', weight = 400) =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}">${XML(value)}</text>`;
  const linkedLine = (x: number, y: number, segments: ProblemTextSegment[], size: number) => {
    let cursor = x;
    return segments.map(segment => {
      const href = safeProblemUrl(segment.href);
      const node = `<text x="${cursor}" y="${y}" font-size="${size}" fill="${href ? '#185fc2' : '#243c59'}"${href ? ' text-decoration="underline"' : ''}>${XML(segment.text)}</text>`;
      cursor += cardTextWidth(segment.text, size);
      return href ? `<a href="${XML(href)}" target="_blank" rel="noopener noreferrer">${node}</a>` : node;
    }).join('');
  };
  const subtitleLines=wrapCardText(card.subtitle,985,19).slice(0,4);
  const titleWidth=card.logoData?750:984;
  const titleSize=Math.min(44,titleWidth/Math.max(1,Math.min(28,Array.from(card.title).length)));
  const titleLines=wrapCardText(card.title,titleWidth,titleSize);
  const headerLineY=75+(titleLines.length-1)*(titleSize+8)+28,nameY=headerLineY+48;
  const subtitleY=nameY+32;
  const blocks: string[] = []; let y = subtitleY+Math.max(0,subtitleLines.length-1)*26+30;
  if (selectedMetrics.length) {
    const width = (1000 - (selectedMetrics.length - 1) * 12) / selectedMetrics.length;
    for (const [i, m] of selectedMetrics.entries()) {
      const x = 40 + i * (width + 12); const blue = ['attempted', 'solved', 'submissions'].includes(m.id);
      const accent = blue ? '#1762e8' : '#f47a20';
      blocks.push(`<rect x="${x}" y="${y}" width="${width}" height="130" rx="16" fill="${blue ? '#f2f7ff' : '#fff6ed'}" stroke="${blue ? '#c9ddff' : '#ffd9b8'}"/>`);
      blocks.push(text(x + 18, y + 36, m.label, 20, '#31496b', 600), text(x + 18, y + 98, String(m.value), Math.min(46, (width - 65) / (String(m.value).length * 0.6)), accent, 800),
        text(x + width - 36, y + 99, m.unit, 20, accent, 600));
    }
    y += 150;
  }
  const charts:Array<{title:string;points:Array<{topic:string;score?:number;level?:string}>}>=[];
  const knowledgePoints=card.knowledge.filter(k=>k.score&&k.level!=='not_observed'&&options.radarTopics?.includes(k.topic));
  if(options.radar && card.hasSyllabus && knowledgePoints.length>=3 && knowledgePoints.length<=6)charts.push({title:'当堂知识点',points:knowledgePoints});
  if(options.abilityRadar && (card.abilities?.length||0)>=3 && card.abilities!.length<=6)charts.push({title:'当堂表现与能力',points:card.abilities!});
  if(charts.length){
    const width=charts.length===2?490:1000,h=470;
    charts.forEach((chart,index)=>{
      const left=40+index*510,cx=left+width/2,cy=y+232,r=charts.length===2?104:146;
      blocks.push(`<g data-chart="${index}"><rect x="${left}" y="${y}" width="${width}" height="${h}" rx="20" fill="white" stroke="#c7daf6"/>`,text(left+24,y+42,chart.title+'参考图',25,'#1451b4',700));
      const points=chart.points;
      if(points.length>=3&&points.length<=6){
        const point=(i:number,scale:number)=>{const a=i*2*Math.PI/points.length-Math.PI/2;return [cx+Math.cos(a)*r*scale,cy+Math.sin(a)*r*scale];};
        for(let ring=1;ring<=5;ring++)blocks.push(`<polygon points="${points.map((_,i)=>point(i,ring/5).join(',')).join(' ')}" fill="none" stroke="#d2e0f3"/>`);
        points.forEach((k,i)=>{const [px,py]=point(i,1),[tx,ty]=point(i,1.38);blocks.push(`<path d="M${cx} ${cy}L${px} ${py}" stroke="#d2e0f3"/>`);
          const short=Array.from(k.topic).slice(0,12).join('')+(Array.from(k.topic).length>12?'…':'');
          wrapCardText(short,charts.length===2?100:180,17).forEach((line,n)=>blocks.push(`<text x="${tx}" y="${ty+n*21}" text-anchor="middle" font-size="17" fill="#173761">${XML(line)}</text>`));
        });
        blocks.push(`<polygon points="${points.map((k,i)=>point(i,k.score!/5).join(',')).join(' ')}" fill="#246cec" fill-opacity="0.18" stroke="#246cec" stroke-width="3"/>`);
        points.forEach((k,i)=>{const [px,py]=point(i,k.score!/5);blocks.push(`<circle cx="${px}" cy="${py}" r="4" fill="#246cec"/>`);});
      }
      blocks.push(text(left+24,y+430,'本堂表现 · 满分 5 分',16,'#6b7c94'),'</g>');
    });y+=h+18;
  }
  let sectionIndex=0;
  for (const section of selectedSections) {
    const body:string[]=[];
    if(section.id==='knowledge'&&card.knowledge.length){
      for(const row of knowledgeRowsForCard(card.knowledge))body.push(knowledgePoint(row,options.ratings||'none'));
    }else{
      for(const point of cardPoints(section.text)){
        const visible=publicEvidenceReason(point);if(visible)body.push(visible);
      }
    }
    if(section.id==='completion')for(const problem of card.problems||[]){
      body.push(`${problem.title}（${problem.solved?'已完成':'未完成'}，提交 ${problem.attempts} 次）`);
    }
    const bodyWidth=options.compact?930:687,fontSize=options.compact?22:24;
    const lines:ProblemTextSegment[][]=[];
    body.forEach(row=>lines.push(...wrapLinkedCardText(`${body.length>1?'• ':''}${row}`,bodyWidth,fontSize,[...(card.problems||[]),...(card.referenceProblems||[])])));
    if(!lines.length)continue;
    const i=sectionIndex++;
    const sectionTitle=`${i+1}. ${section.title}`;
    if(options.compact){
      const h=lines.length*34+76;
      blocks.push(`<rect x="40" y="${y}" width="1000" height="${h}" rx="20" fill="white" stroke="#c7daf6"/>`,text(70,y+42,sectionTitle,27,'#1451b4',700));
      lines.forEach((line,n)=>blocks.push(linkedLine(70,y+76+n*34,line,22)));y+=h+14;continue;
    }
    const titleLines = wrapCardText(section.title, 188, 27);
    const h = Math.max(150, lines.length * 38 + 54, titleLines.length * 38 + 64);
    blocks.push(`<rect x="40" y="${y}" width="1000" height="${h}" rx="22" fill="white" stroke="#c7daf6" stroke-width="1.5"/>
      <path d="M300 ${y + 26} V${y + h - 26}" stroke="#adcbef" stroke-dasharray="3 4"/>
      <circle cx="78" cy="${y + 42}" r="20" fill="#eaf2ff"/>`);
    blocks.push(text(70, y + 49, String(i + 1), 22, '#1762e8', 800));
    titleLines.forEach((l, n) => blocks.push(text(65, y + 91 + n * 38, l, 27, '#1451b4', 700)));
    lines.forEach((line, n) => blocks.push(linkedLine(330,y+48+n*38,line,24)));
    y += h + 18;
  }
  const sloganLines=wrapCardText(cardFooterSlogan(card),930,25);
  const footerHeight=Math.max(74,34+sloganLines.length*32);
  blocks.push(`<rect x="40" y="${y}" width="1000" height="${footerHeight}" rx="20" fill="#fff5e9" stroke="#ffcb95"/>`);
  sloganLines.forEach((line,index)=>blocks.push(text(72,y+46+index*32,line,25,'#b7570d',700)));
  const height = y + footerHeight + 40;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}" viewBox="0 0 1080 ${height}" role="img" aria-label="课堂学习反馈">
    <defs><linearGradient id="paper" x2="0" y2="1"><stop stop-color="#ffffff"/><stop offset="1" stop-color="#f5f9ff"/></linearGradient></defs>
    <rect width="1080" height="${height}" fill="url(#paper)"/>
    <g font-family="'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif">
    ${titleLines.map((line,i)=>text(48,75+i*(titleSize+8),line,titleSize,'#092b6d',800)).join('')}
    ${card.logoData && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(card.logoData) ? `<image x="845" y="30" width="175" height="66" href="${XML(card.logoData)}" preserveAspectRatio="xMidYMid meet"/>` : ''}
    <path d="M48 ${headerLineY}H1032" stroke="#dce7f4" stroke-width="2"/>
    ${text(48,nameY,'学员：' + card.name, Math.min(30, 980 / (Array.from(card.name).length + 3)), '#14488d', 700)}
    ${subtitleLines.map((l, i) => text(48, subtitleY + i * 26, l, 19, '#607592')).join('')}
    ${blocks.join('')}</g></svg>`;
}
