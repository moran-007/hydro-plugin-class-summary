// Bounded, read-only XLSX import in the user's browser. No external libraries, network uploads or formula execution.
const decoder=new TextDecoder('utf-8');
async function zipParts(file){
 if(file.size>2*1024*1024)throw new Error('文件不得超过 2 MB');
 const bytes=new Uint8Array(await file.arrayBuffer()),view=new DataView(bytes.buffer);let end=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(view.getUint32(i,true)===0x06054b50){end=i;break;}
 if(end<0)throw new Error('不是有效的 .xlsx 文件，请勿使用 .xls 或加密工作簿');
 const count=view.getUint16(end+10,true);let pos=view.getUint32(end+16,true),total=0;const map=new Map();
 if(count>512)throw new Error('工作簿结构过于复杂，请使用下载的模板');
 for(let i=0;i<count;i++){
  if(pos+46>bytes.length||view.getUint32(pos,true)!==0x02014b50)throw new Error('文件目录损坏');
  const flags=view.getUint16(pos+8,true),method=view.getUint16(pos+10,true),compressed=view.getUint32(pos+20,true),size=view.getUint32(pos+24,true),len=view.getUint16(pos+28,true),extra=view.getUint16(pos+30,true),comment=view.getUint16(pos+32,true),offset=view.getUint32(pos+42,true);
  if(flags&1 || size>2*1024*1024 || (total+=size)>8*1024*1024)throw new Error('不支持加密文件或解压后过大的工作簿');
  const name=decoder.decode(bytes.slice(pos+46,pos+46+len));if(map.has(name))throw new Error('工作簿含重复文件项');map.set(name,{method,compressed,size,offset});pos+=46+len+extra+comment;
 }
 if([...map.keys()].some(n=>/vbaProject|externalLinks/i.test(n)))throw new Error('不支持宏或外部链接，请使用纯文本模板');
 return async name=>{
  const e=map.get(name);if(!e)return null;const p=e.offset;
  if(p+30>bytes.length||view.getUint32(p,true)!==0x04034b50)throw new Error('文件内容损坏');
  const start=p+30+view.getUint16(p+26,true)+view.getUint16(p+28,true);if(start+e.compressed>bytes.length)throw new Error('文件内容越界');
  let raw=bytes.slice(start,start+e.compressed);
  if(e.method===8){
   if(typeof DecompressionStream==='undefined')throw new Error('当前浏览器不支持 Excel 解压，请使用较新 Chrome / Edge 或 Markdown 录入');
   const reader=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();let length=0;const chunks=[];
   while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>e.size||length>2*1024*1024){await reader.cancel();throw new Error('文件解压大小超限');}chunks.push(value);}
   raw=new Uint8Array(length);let at=0;for(const c of chunks){raw.set(c,at);at+=c.length;}
  }else if(e.method!==0)throw new Error('不支持的 Excel 压缩格式');
  if(raw.length!==e.size)throw new Error('文件大小校验失败');
  const text=decoder.decode(raw);if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('不支持自定义 XML 实体');
  const xml=new DOMParser().parseFromString(text,'application/xml');if(xml.querySelector('parsererror'))throw new Error('工作簿 XML 损坏');return xml;
 };
}
export async function readSyllabusXlsx(file){
 if(!/\.xlsx$/i.test(file.name))throw new Error('请选择 .xlsx 文件；不支持 .xls 或宏工作簿');
 const part=await zipParts(file),book=await part('xl/workbook.xml'),rels=await part('xl/_rels/workbook.xml.rels');
 const sheets=Array.from(book?.getElementsByTagNameNS('*','sheet')||[]),sheet=sheets.find(s=>s.getAttribute('name')==='知识点');
 if(!sheet||!rels)throw new Error('找不到“知识点”工作表，请使用下载的模板');
 const rid=sheet.getAttribute('r:id')||sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');
 const rel=Array.from(rels.getElementsByTagNameNS('*','Relationship')).find(r=>r.getAttribute('Id')===rid);
 if(!rel||rel.getAttribute('TargetMode')==='External')throw new Error('不支持外部工作表');
 let path=rel.getAttribute('Target')||'';path=path.startsWith('/')?path.slice(1):'xl/'+path;
 if(path.includes('..')||path.includes('://'))throw new Error('不支持的工作表路径');
 const xml=await part(path);if(!xml)throw new Error('工作表不存在');
 const shared=await part('xl/sharedStrings.xml'),strings=Array.from(shared?.getElementsByTagNameNS('*','si')||[]).map(s=>Array.from(s.getElementsByTagNameNS('*','t')).map(t=>t.textContent).join(''));
 const rows=[];for(const row of Array.from(xml.getElementsByTagNameNS('*','row'))){
  const values=[];for(const cell of Array.from(row.getElementsByTagNameNS('*','c'))){
   if(cell.getElementsByTagNameNS('*','f').length)throw new Error('模板只接受纯文本，请将公式转换为值后导入');
   const ref=cell.getAttribute('r')||'';const letters=ref.match(/^[A-Z]+/)?.[0];if(!letters)throw new Error('单元格地址无效');
   let col=0;for(const c of letters)col=col*26+c.charCodeAt(0)-64;
   const type=cell.getAttribute('t'),raw=cell.getElementsByTagNameNS('*','v')[0]?.textContent||'';
   const val=type==='s'?strings[Number(raw)]??'':type==='inlineStr'?Array.from(cell.getElementsByTagNameNS('*','t')).map(t=>t.textContent).join(''):raw;
   if(col>5&&val.trim())throw new Error('只接受模板的 5 列数据');if(col<=5)values[col-1]=val;
  }
  if(values.some(v=>v?.trim()))rows.push(Array.from({length:5},(_,i)=>values[i]||''));
  if(rows.length>101)throw new Error('最多导入 100 个知识点');
 }
 const headers=['课程大纲名称','知识点名称','知识点说明','匹配关键词','本站题号'];if(!rows.length||headers.some((h,i)=>rows[0][i].trim()!==h))throw new Error('第一行需保留模板的 5 个中文列名');
 const data=rows.slice(1);if(!data.length)throw new Error('工作表没有知识点');
 const titles=[...new Set(data.map(r=>r[0].trim()).filter(Boolean))];if(titles.length!==1)throw new Error('一份文件只能包含一个课程大纲名称');
 const title=titles[0];if(title.length>100)throw new Error('大纲名称超过 100 字');
 for(const r of data){if(!r[1].trim()||r[1].length>60||r[2].length>1000)throw new Error('知识点名称必填且最多 60 字，说明最多 1000 字');if(r[4].trim()&&!/^\d+(?:[\s,，]+\d+)*$/.test(r[4].trim()))throw new Error('本站题号仅接受正整数，多个用逗号分隔');}
 return {title,rows:data};
}
export function syllabusRowsMarkdown({title,rows}) {
 return '# '+title+'\n\n'+rows.map(r=>'## '+r[1]+'\n说明：'+r[2]+'\n关键词：'+r[3]+'\n题号：'+r[4]).join('\n\n');
}
