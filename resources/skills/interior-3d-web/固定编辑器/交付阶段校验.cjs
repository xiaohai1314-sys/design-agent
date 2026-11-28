// Checks machine-verifiable delivery evidence; never substitutes for visual review.
function inspectDelivery(scene,contract,readEvidence){
 const fail=m=>{throw Error('交付阶段检查：'+m)},stage=scene.delivery?.stage,expected=contract.schemeMap.map(s=>s.sceneSchemeId);
 if(!['review','design-draft','design-final'].includes(stage))fail('必须声明 delivery.stage：review / design-draft / design-final');
 if(contract.config.deliveryWorkflow==='direct-design/1.0'){
  if(contract.config.uncertaintyPolicy!=='draft')fail('直接生成任务必须允许标注估算后继续生成');
  if(!expected.length)fail('直接生成任务缺少已选风格');
  if(stage==='review'||!expected.includes(scene.style))fail('直接生成任务不能交付核对稿或白模，必须默认显示已选设计方案');
 }
 if(stage==='review'){
  if(scene.style!=='review'||!scene.schemes.review)fail('核对稿必须使用独立 review 方案');
  for(const id of expected){const s=scene.schemes[id];if(s.objects.length||!['pending','deferred'].includes(s.styleAudit?.status))fail(id+' 核对阶段不得包含伪精装家具');}
  return {stage,visualVerified:false};
 }
 if(stage==='design-draft'&&contract.config.uncertaintyPolicy!=='draft')fail('用户尚未选择按估算生成草案，请重新导出任务包或先交核对稿');
 if(stage==='design-final'&&(scene.recognition?.status!=='reviewed'||scene.recognition.unresolved?.length||scene.drawing?.status!=='user-calibrated'))fail('最终设计须完成尺度和关键歧义核对');
 for(const id of expected){
  const s=scene.schemes[id];if(!s)fail('缺少所选风格方案：'+id);const audit=s.styleAudit,ids=new Set(s.objects.map(o=>o.id));
  if(!s.objects.length||!['draft','complete'].includes(audit?.status))fail(id+' 尚未生成设计对象');
  if(stage==='design-final'&&audit.status!=='complete')fail(id+' 尚未完成验收');
  if(s.objects.some(o=>!o.material||(!o.material.preset&&!o.material.texture)))fail(id+' 家具缺少实际材质映射');
  const brief=contract.config.styleBriefs?.find(s=>s.id===id),detailedTypes=['sofa','sectional','curvedSofa','roundSofa','chair','lounge','table','roundTable','cabinet','bed','lamp','rug'];
  const detailed=brief?.furnitureProfile||(id==='custom'&&s.customProfile);
  if(detailed&&s.objects.some(o=>detailedTypes.includes(o.type)&&(o.furnitureDetail?.version!=='furniture-detail/1.0'||o.furnitureDetail.styleId!==id)))fail(id+' 主要家具未接入本次精细化风格接口');
  const refs=contract.config.styleMode==='custom'?contract.config.customStyleReferenceIds:contract.config.styleBriefs?.find(s=>s.id===id)?.referenceImageIds;
  const allowedRefs=new Set(refs||[]);
  if(brief?.surfaceDecorProfile||(id==='custom'&&s.customProfile)){
   const surfaces=scene.architecture.filter(o=>['floor','wall','ceiling'].includes(o.type)),surfaceItems=audit.surfaceItems;
   if(surfaces.some(o=>!s.surfaceOverrides?.[o.id]))fail(id+' 墙地顶缺少独立表面材质');
   if(!Array.isArray(surfaceItems)||surfaces.some(o=>!surfaceItems.some(a=>a.objectId===o.id)))fail(id+' 墙地顶缺少逐项材质证据');
   for(const item of surfaceItems){if(!surfaces.some(o=>o.id===item.objectId)||!['implemented','approximate','missing'].includes(item.status)||typeof item.feature!=='string'||!item.feature.trim()||typeof item.difference!=='string')fail(id+' 表面验收记录无效');if(allowedRefs.size&&(!item.referenceImageIds?.length||item.referenceImageIds.some(r=>!allowedRefs.has(r))))fail(id+' 表面未绑定本次参考图');}
   if(!s.objects.some(o=>o.type==='decor')&&!(typeof audit.decorOmission==='string'&&audit.decorOmission.trim().length>=8))fail(id+' 未还原装饰或说明不布置原因');
   if(!Array.isArray(audit.screenshots)||audit.screenshots.length<3)fail(id+' 需要整体、材质近景、软装近景三类截图');
  }
  const items=audit.items;if(!Array.isArray(items)||!items.length)fail(id+' 缺少逐项风格证据');
  for(const item of items){
   if(!ids.has(item.objectId)||typeof item.feature!=='string'||!item.feature.trim()||!['implemented','approximate','missing'].includes(item.status)||typeof item.difference!=='string')fail(id+' 风格证据必须绑定真实家具、特征和差异');
   if(allowedRefs.size&&(!Array.isArray(item.referenceImageIds)||!item.referenceImageIds.length||item.referenceImageIds.some(r=>!allowedRefs.has(r))))fail(id+' 证据未绑定本次参考图');
  }
  if(s.objects.some(o=>!items.some(i=>i.objectId===o.id)))fail(id+' 有家具未进行风格逐项核对');
  if(!Array.isArray(audit.screenshots)||!audit.screenshots.length)fail(id+' 缺少实际网页截图');
  for(const file of audit.screenshots){const bytes=readEvidence(file);if(!bytes||bytes.length<16)fail('截图文件无效：'+file);const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),jpg=bytes[0]===255&&bytes[1]===216,webp=bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';if(!png&&!jpg&&!webp)fail('截图必须为PNG/JPEG/WebP：'+file);}
 }
 return {stage,visualVerified:false,note:'仅检查证据存在及引用关系，照片相似度、造型与截图真实性仍须实际验收'};
}
module.exports={inspectDelivery};
