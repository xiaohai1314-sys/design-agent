// Skill entrypoint. Reads the per-task config JSON by absolute path and
// resolves asset paths from that config instead of copying them into the skill folder.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function resolveListed(root,listed){
 if(typeof listed!=='string'||!listed.trim())throw Error('配置包含空路径');
 if(path.isAbsolute(listed)){
  const resolved=path.resolve(listed);
  if(!fs.existsSync(resolved)||!fs.statSync(resolved).isFile())throw Error('素材不存在：'+listed);
  return resolved;
 }
 if(listed.split(/[\/]/).some(p=>p==='..'||p===''))throw Error('配置包含不安全的相对路径');
 const resolved=path.resolve(root,listed),rel=path.relative(root,resolved);
 if(rel.startsWith('..')||path.isAbsolute(rel))throw Error('相对路径越出技能目录');
 const real=fs.realpathSync(resolved),realRel=path.relative(fs.realpathSync(root),real);
 if(realRel.startsWith('..')||path.isAbsolute(realRel))throw Error('相对路径链接越出技能目录');
 return resolved;
}
function inspectTask(root,scene,preview=false,configPath){
 if(typeof configPath!=='string'||!path.isAbsolute(configPath))throw Error('必须用绝对路径指定本次配置 JSON');
 const manifest=JSON.parse(fs.readFileSync(configPath,'utf8'));
 if(manifest.format!=='interior-task/1.0'||manifest.engineVersion!=='jzxz-interior/1.0.0')throw Error('室内三维配置版本不兼容');
 if(!manifest.taskId||typeof manifest.outputDir!=='string'||!path.isAbsolute(manifest.outputDir)||!manifest.primarySource)throw Error('室内三维配置不完整');
 const files=Array.isArray(manifest.attachments)?manifest.attachments:[manifest.primarySource];
 for(const f of files){if(!f||typeof f.path!=='string'||!f.sha256||!Number.isInteger(f.bytes))throw Error('素材记录不完整');const bytes=fs.readFileSync(resolveListed(root,f.path));if(bytes.length!==f.bytes||digest(bytes)!==f.sha256)throw Error('素材已变动：'+f.path+'；请回到配置页重新生成，勿静默替换底图');}
 const src=manifest.primarySource,gen=scene.generation;
 if(scene.isSample!==false)throw Error('禁止使用示例场景：isSample 必须为 false');
 if(!gen||gen.taskId!==manifest.taskId||gen.sourceFileId!==src.id||gen.sourceSha256!==src.sha256||gen.page!==src.page)throw Error('场景没有绑定本次任务、底图和页码，禁止沿用旧场景');
 if(scene.source?.name!==src.name)throw Error('场景来源名称不是本次主图');
 const match=scene.source?.imageData?.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
 if(!match)throw Error('场景必须内嵌实际底图位图');
 if(src.kind==='image'){
  if(digest(Buffer.from(match[2],'base64'))!==src.sha256)throw Error('内嵌底图与本次原图内容不同');
  if(scene.drawing?.sourceWidth!==src.width||scene.drawing?.sourceHeight!==src.height)throw Error('场景原图像素尺寸不一致');
 }else if(scene.source.derivedFromSha256!==src.sha256||scene.source.page!==src.page){throw Error('PDF 栅格图必须记录原 PDF 哈希及选定页码');}
 const r=scene.recognition;
 if(!r||!['needs-review','reviewed'].includes(r.status)||typeof r.summary!=='string'||!r.summary.trim()||!Array.isArray(r.unresolved))throw Error('缺少本次识别总结和待核对项 recognition');
 const w=scene.drawing?.sourceWidth,h=scene.drawing?.sourceHeight;
 const all=[...(scene.architecture||[]),...Object.values(scene.schemes||{}).flatMap(s=>s.objects||[])];
 if(!all.length)throw Error('未生成实际场景');
 for(const o of all){
  const e=o.sourceEvidence,b=e?.pixelBounds;
  if(e?.sourceFileId!==src.id||e?.sourceSha256!==src.sha256||!Array.isArray(b)||b.length!==4||!b.every(Number.isFinite)||b[0]<0||b[1]<0||b[2]<=0||b[3]<=0||b[0]+b[2]>w+.01||b[1]+b[3]>h+.01||!Array.isArray(e.inferred))throw Error('对象 '+o.id+' 缺少本次底图原像素证据或推断清单');
 }

 const contract={config:manifest.config,schemeMap:manifest.schemeMap};
 if(!contract.config||!Array.isArray(contract.schemeMap))throw Error('缺少本次参数或风格映射');
 const expected=contract.schemeMap.map(s=>s.sceneSchemeId);
 for(const id of expected)if(!scene.schemes?.[id])throw Error('缺少所选风格方案：'+id);
 for(const id of Object.keys(scene.schemes||{}))if(!['base','mid','review',...expected].includes(id))throw Error('包含未选择的风格：'+id);
 if(scene.schemes?.mid?.objects?.length)throw Error('mid 只允许作为空兼容槽');
 if(!['base','review'].includes(scene.style)&&!expected.includes(scene.style))throw Error('默认风格不属于本次选择');
 if(!preview)require('./固定编辑器/交付阶段校验.cjs').inspectDelivery(scene,contract,file=>fs.readFileSync(resolveListed(root,file)));
 return manifest;
}
if(require.main===module){
 try{
  const args=process.argv.slice(2),previewIndex=args.indexOf('--preview'),preview=previewIndex>=0;
  if(preview)args.splice(previewIndex,1);
  const [config,input,output]=args;
  if(!config||!input||!output)throw Error('用法：node 生成本次网页.cjs <室内三维生成配置.json> <本次方案.scene.json> <输出.html> [--preview]');
  if(!path.isAbsolute(config)||!path.isAbsolute(input)||!path.isAbsolute(output))throw Error('配置、场景和输出都必须使用绝对路径');
  if(path.extname(output).toLowerCase()!=='.html')throw Error('输出必须为 HTML');
  const scene=JSON.parse(fs.readFileSync(input,'utf8'));inspectTask(__dirname,scene,preview,config);
  if(preview){scene.delivery={...scene.delivery,stage:'design-draft'};for(const s of Object.values(scene.schemes))if(s.styleAudit?.status==='complete')s.styleAudit.status='draft';}
  const engineDir=path.join(__dirname,'固定编辑器');
  const {assemble}=require(path.join(engineDir,'组装网页.cjs'));
  const code=JSON.parse(fs.readFileSync(path.join(engineDir,'固定编辑器代码.json'),'utf8'));
  const html=assemble(code,scene);fs.writeFileSync(output,html,{encoding:'utf8',flag:'wx'});
  console.log('已按本次底图绑定组装：'+path.resolve(output));
  console.log('来源、证据字段、格式和代码完整性已核对；户型几何准确性仍须原图叠加验收。');
 }catch(e){console.error(e.message);process.exitCode=1;}
}
module.exports={inspectTask};
