import type { FeedbackPageSettings } from './types';
export const DEFAULT_CARD_SLOGANS = [
  '把每一次练习，变成下一步成长的依据。',
  '认真复盘本堂收获，让下一步练习更有方向。',
  '从真实练习出发，把今天的发现变成明天的进步。',
  '发现问题、及时复盘，让每一步成长都有迹可循。',
  '在练习中积累方法，在总结中明确下一步方向。',
  '每一次调试与修正，都在为更扎实的进步积累经验。',
];
export function parsePageSettings(get:(name:string)=>unknown,domainId:string,uid:number):FeedbackPageSettings {
  const campuses=[...new Set(String(get('campuses')||'').split(/\r?\n/).map(n=>n.trim()).filter(Boolean))];
  if(campuses.length>30||campuses.some(n=>n.length>60))throw new Error('最多配置 30 个校区，每个名称不超过 60 字');
  const defaultCampus=String(get('defaultCampus')||'').trim();
  if(defaultCampus&&!campuses.includes(defaultCampus))throw new Error('默认校区须在校区列表中');
  const logoData=String(get('logoData')||'');
  if(logoData){
    if(logoData.length>160000||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(logoData))throw new Error('Logo 须使用页面转换后的 PNG 图片，且不超过约 120 KB');
    const bytes=Buffer.from(logoData.split(',')[1],'base64');
    if(bytes.length<33||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR'||bytes.readUInt32BE(16)>1024||bytes.readUInt32BE(20)>1024||!bytes.readUInt32BE(16)||!bytes.readUInt32BE(20))throw new Error('Logo 图片格式或尺寸无效');
  }
  const cardTitle=String(get('cardTitle')||'').trim();if(cardTitle.length>40)throw new Error('默认反馈卡标题最多 40 字');
  const configuredSlogans=[...new Set(String(get('cardSlogans')||'').split(/\r?\n/).map(value=>value.trim()).filter(Boolean))];
  if(configuredSlogans.length>30||configuredSlogans.some(value=>value.length>80))throw new Error('最多配置 30 条卡片标语，每条不超过 80 字');
  const cardSlogans=configuredSlogans.length?configuredSlogans:[...DEFAULT_CARD_SLOGANS];
  return {domainId,logoData,campuses,defaultCampus,cardTitle,cardSlogans,
    allowNamedClassShare:String(get('allowNamedClassShare')||'')==='1',updatedAt:new Date(),updatedBy:uid};
}
