// Shared scene validator
function validateScene(s) {
  const fail = m => { throw Error('场景校验失败：' + m); };
  const vec = (v,n) => Array.isArray(v) && v.length===n && v.every(Number.isFinite);
  const positive = n => Number.isFinite(n) && n>0;
  const text = v => typeof v==='string' && v.length>0 && v.length<500 && !/[<>]/.test(v);
  const id = v => typeof v==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
  const raster = v => typeof v==='string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);
  function walk(v) {
    if (!v || typeof v!=='object') return;
    for (const [k,x] of Object.entries(v)) {
      if (['__proto__','constructor','prototype'].includes(k)) fail('禁止原型字段');
      walk(x);
    }
  }
  walk(s);
  if(s?.format!=='interior-studio/1' || s.engineVersion!=='jzxz-interior/1.0.0') fail('格式或固定引擎版本不匹配');
  if(!text(s.name) || !Number.isInteger(s.revision) || s.revision<1 || typeof s.isSample!=='boolean') fail('项目名称、revision 或 isSample 无效');
  if(!Array.isArray(s.architecture)||!Array.isArray(s.rooms)||!s.rooms.length||!s.schemes) fail('缺少结构、房间或方案');
  if(!s.source || !text(s.source.name) || !raster(s.source.imageData)) fail('必须内嵌实际底图 PNG/JPEG/WebP');
  const d=s.drawing;
  if(!d || ![d.width,d.height,d.sourceWidth,d.sourceHeight,d.scaleX,d.scaleZ].every(positive) || !vec(d.origin,2)) fail('图纸像素到米制坐标映射无效');
  if(!['estimated','user-calibrated'].includes(d.status)) fail('尺度状态无效');
  const roomIds=new Set();
  for(const r of s.rooms) {
    if(!id(r.id)||roomIds.has(r.id)||!text(r.name)||!vec(r.center,2)||!vec(r.size,2)||!r.size.every(positive)) fail('房间名称、ID 或尺寸无效');
    if(!Array.isArray(r.polygon)||r.polygon.length<3||!r.polygon.every(p=>vec(p,2))) fail('房间必须有 XZ 边界多边形');
    roomIds.add(r.id);
  }
  const types=['wall','floor','ceiling','window','door','rug','cabinet','sofa','sectional','curvedSofa','roundSofa','roundTable','table','chair','lounge','bed','lamp','toilet','bathtub','decor'];
  const ids=new Set();
  function object(o,layer) {
    if(!o || !id(o.id)||ids.has(o.id)||!text(o.name)) fail('对象名称或唯一 ID 无效');
    ids.add(o.id);
    if(o.layer!==layer||!types.includes(o.type)) fail(o.id+'：不支持的图层或模型类别');
    if(!vec(o.pos,3)||!vec(o.size,3)||!o.size.every(positive)||!Number.isFinite(o.rotation)) fail(o.id+'：坐标、尺寸或旋转无效');
    if(!/^#[0-9a-fA-F]{6}$/.test(o.color)||typeof o.visible!=='boolean') fail(o.id+'：颜色或可见性无效');
    if(o.room!=='all'&&!roomIds.has(o.room)) fail(o.id+'：房间引用不存在');
    if(o.polygon && (!Array.isArray(o.polygon)||o.polygon.length<3||!o.polygon.every(p=>vec(p,2))||new Set(o.polygon.map(p=>p[0])).size<2||new Set(o.polygon.map(p=>p[1])).size<2)) fail(o.id+'：退化或无效多边形');
    if(o.material) {
      const m=o.material;
      if(m.texture && !raster(m.texture)) fail(o.id+'：贴图必须为内嵌位图');
      if(m.textureSize!==undefined&&!positive(m.textureSize)) fail(o.id+'：贴图物理宽度无效');
      if(m.rotation!==undefined&&!Number.isFinite(m.rotation)) fail(o.id+'：贴图角度无效');
      if(m.roughness!==undefined&&(!Number.isFinite(m.roughness)||m.roughness<0||m.roughness>1)) fail(o.id+'：粗糙度无效');
    }
  }
  for(const o of s.architecture) object(o,'architecture');
  if(!s.architecture.some(o=>o.id==='floor'&&o.type==='floor')||!s.architecture.some(o=>o.type==='wall')) fail('必须有 floor 主地面和墙体');
  if(!s.schemes.base || !s.schemes.mid) fail('兼容固定引擎须保留 base 和 mid 方案，可为空家具数组');
  for(const [key,scheme] of Object.entries(s.schemes)) {
    if(!id(key)||!text(scheme.name)||!Array.isArray(scheme.objects)) fail('方案定义无效');
    scheme.objects.forEach(o=>object(o,'design'));
  }
  if(!id(s.style)||!s.schemes[s.style]) fail('默认方案不存在');
  if(!Array.isArray(s.cameras)) fail('缺少 cameras 数组');
  for(const c of s.cameras) if(!id(c.id)||!roomIds.has(c.room)||!text(c.name)||!vec(c.position,3)||!vec(c.target,3)||!Number.isFinite(c.fov)||c.fov<10||c.fov>120) fail('机位定义无效');
  if(!Array.isArray(s.assumptions)||!s.assumptions.every(text)) fail('必须列明推断 assumptions');
  if(s.calibration && ![s.calibration.width,s.calibration.depth,s.calibration.height].every(positive)) fail('标定尺寸无效');
  if(s.display) {
    if(!['three','dual','plan'].includes(s.display.layout)||!['material','arctic'].includes(s.display.mode)) fail('显示模式无效');
    const c=s.display.camera;
    if(c && (!vec(c.position,3)||!vec(c.target,3)||!Number.isFinite(c.fov)||c.fov<10||c.fov>120)) fail('相机状态无效');
  }

















  // BEGIN FURNITURE VALIDATION
  // Optional, explicitly opted-in detailed furniture; do not reinterpret review placeholders.
  for(const scheme of Object.values(s.schemes))for(const o of scheme.objects){
    const f=o.furnitureDetail;if(!f)continue;
    const allowed=[...['ref_warm','ref_bauhaus','ref_italian','minimal','scandi','wabi','oriental','cream'],'custom'];
    if(f.version!=='furniture-detail/1.0'||!allowed.includes(f.styleId))fail(o.id+'：家具精细化版本或风格无效');
    if(f.seatCount!==undefined&&(!Number.isInteger(f.seatCount)||f.seatCount<2||f.seatCount>4))fail(o.id+'：坐垫分段必须为2–4');
    if(f.usage!==undefined&&!['dining','coffee','desk'].includes(f.usage))fail(o.id+'：家具用途无效');
    if(f.cabinetVariant!==undefined&&(o.type!=='cabinet'||!['sideboard','wardrobe','base','upper','display','bookcase','vanity'].includes(f.cabinetVariant)))fail(o.id+'：柜体分型无效');
    for(const key of ['bays','shelves'])if(f[key]!==undefined&&(!Number.isInteger(f[key])||f[key]<(key==='bays'?1:2)||f[key]>(key==='bays'?6:7)))fail(o.id+'：柜体分仓层数无效');
    if(f.materials){if(typeof f.materials!=='object'||Array.isArray(f.materials))fail(o.id+'：分件材质无效');for(const [role,m]of Object.entries(f.materials)){
      if(!['wood','fabric','accent','metal','stone','linen','boucle','leather','paper','glass','dark','rug'].includes(role)||!m||typeof m!=='object')fail(o.id+'：未知分件材质角色');
      if(m.color!==undefined&&!/^#[0-9a-fA-F]{6}$/.test(m.color))fail(o.id+'：分件颜色无效');
      if(m.texture&&!raster(m.texture))fail(o.id+'：分件贴图需为内嵌位图');
      if(m.roughness!==undefined&&(!Number.isFinite(m.roughness)||m.roughness<0||m.roughness>1))fail(o.id+'：分件粗糙度无效');
    }}
  }
  // BEGIN CUSTOM STYLE VALIDATION
  // 自定义风格的造型只能从已实现选型中挑，颜色与材质自由取值；由 AI 依据用户上传的参考图填写。
  if(s.schemes.custom?.customProfile!==undefined||[...Object.values(s.schemes)].some(sc=>sc.objects.some(o=>o.furnitureDetail?.styleId==='custom'||o.decorDetail?.styleId==='custom'))){
    const p=s.schemes.custom?.customProfile,hex=v=>typeof v==='string'&&/^#[0-9a-fA-F]{6}$/.test(v);
    const options={sofa:['boucle-roll','curved','grid','linen-module','low-module','pillowy','wood-cloud','wood-module'],chair:['barrel','cantilever','shell','sling','tubular','wishbone','woven','wrap'],table:['ball-feet','glass-frame','nested-stone','slab','stone-columns','timber-slab','travertine','wood-pedestal'],cabinet:['circle-panel','color-grid','drawers','flush','fluted','lattice','plinth','recessed'],bed:['channel','platform','soft-roll','tube-frame','upholstered','wide-soft','wood-channel','wood-frame'],lamp:['arc','geometric','globe','lantern','linear','mushroom','paper-cluster','stone-dome'],art:['botanical','geometry','landscape','line','monochrome','organic','relief'],rug:['border','geometry','organic','plain','woven'],vase:['column','round','tall'],plant:['branches','leafy'],pattern:['planks','herringbone','wood-panel','slats','plaster','mineral','stone-tile','marble','travertine'],preset:['concrete','oak','paint','stone','walnut']};
    if(!p||typeof p!=='object'||Array.isArray(p))fail('使用 custom 风格时必须提供 schemes.custom.customProfile');
    if(p.version!=='custom-style/1.0')fail('customProfile.version 必须为 custom-style/1.0');
    const f=p.furniture,d=p.decor,sf=p.surfaces;
    if(!f||typeof f!=='object')fail('customProfile.furniture 缺失');
    for(const k of ['sofa','chair','table','cabinet','bed','lamp'])if(!options[k].includes(f[k]))fail('customProfile.furniture.'+k+' 必须是：'+options[k].join('/'));
    for(const k of ['wood','fabric','accent','metal','stone','rug'])if(!hex(f[k]))fail('customProfile.furniture.'+k+' 必须是 #RRGGBB 颜色');
    if(!d||typeof d!=='object')fail('customProfile.decor 缺失');
    for(const k of ['art','rug','vase','plant'])if(!options[k].includes(d[k]))fail('customProfile.decor.'+k+' 必须是：'+options[k].join('/'));
    for(const k of ['frame','pot','leaf','accent'])if(!hex(d[k]))fail('customProfile.decor.'+k+' 必须是 #RRGGBB 颜色');
    if(!sf||typeof sf!=='object')fail('customProfile.surfaces 缺失');
    for(const k of ['floor','wall','featureWall','ceiling']){const v=sf[k];if(!v||!options.pattern.includes(v.pattern)||!options.preset.includes(v.preset)||!hex(v.color)||!hex(v.accent)||!(Number.isFinite(v.textureSize)&&v.textureSize>0&&v.textureSize<=10)||!(Number.isFinite(v.roughness)&&v.roughness>=0&&v.roughness<=1))fail('customProfile.surfaces.'+k+' 需提供 pattern/preset/color/accent/textureSize/roughness');}
    if(p.joinery!==undefined){if(!p.joinery||typeof p.joinery!=='object')fail('customProfile.joinery 格式无效');for(const k of ['frame','door','trim'])if(p.joinery[k]!==undefined&&!hex(p.joinery[k]))fail('customProfile.joinery.'+k+' 必须是 #RRGGBB 颜色');}
    if(!Array.isArray(p.referenceImageIds)||!p.referenceImageIds.length||!p.referenceImageIds.every(v=>typeof v==='string'&&v))fail('customProfile.referenceImageIds 必须列出本次风格参考图 ID');
    if(!Array.isArray(p.features)||!p.features.length||!p.features.every(v=>typeof v==='string'&&v.trim()))fail('customProfile.features 需写明从参考图提取的特征');
  }
  // END CUSTOM STYLE VALIDATION
  // END FURNITURE VALIDATION

  // BEGIN SPATIAL VALIDATION
  for(const scheme of Object.values(s.schemes)){const l=scheme.lighting;if(!l)continue;for(const [key,min,max]of [['ambient',0,4],['sun',0,5]])if(l[key]!==undefined&&(!Number.isFinite(l[key])||l[key]<min||l[key]>max))throw Error('全局光参数无效');if(l.indoor){const i=l.indoor;if(typeof i.enabled!=='boolean'||typeof i.roomFill!=='boolean'||!Number.isFinite(i.intensity)||i.intensity<0||i.intensity>2||!Number.isFinite(i.kelvin)||i.kelvin<2700||i.kelvin>6500)throw Error('室内灯光参数无效');}}
  for(const o of [...s.architecture,...Object.values(s.schemes).flatMap(v=>v.objects||[])]){
    if(o.openingDetail){const d=o.openingDetail;if(!['door','window'].includes(o.type)||d.version!=='opening-detail/1.0'||!['hinged','fixed','casement'].includes(d.kind))throw Error('门窗构件定义无效：'+o.id);if(d.angle!==undefined&&(!Number.isFinite(d.angle)||d.angle<0||d.angle>120))throw Error('门开启角度无效');if(d.hinge!==undefined&&!['left','right'].includes(d.hinge))throw Error('门铰链方向无效');if(d.opensInto!==undefined&&!['positiveZ','negativeZ'].includes(d.opensInto))throw Error('门开启侧无效');if(d.divisions!==undefined&&(!Number.isInteger(d.divisions)||d.divisions<1||d.divisions>6))throw Error('窗扇数量无效');}
    if(o.quaternion!==undefined&&(!Array.isArray(o.quaternion)||o.quaternion.length!==4||!o.quaternion.every(Number.isFinite)||Math.abs(Math.hypot(...o.quaternion)-1)>.001))throw Error('对象 quaternion 必须是归一化四元数：'+o.id);
  }
  if(s.display?.section){const v=s.display.section;if(typeof v.enabled!=='boolean'||!Number.isFinite(v.height)||v.height<=0||v.height>1000)throw Error('墙体剖切高度无效');}
  // END SPATIAL VALIDATION

  // BEGIN SURFACE DECOR VALIDATION
  const surfaceStyles=[...['ref_warm','ref_bauhaus','ref_italian','minimal','scandi','wabi','oriental','cream'],'custom'];
  const patterns=['planks','herringbone','wood-panel','slats','plaster','mineral','stone-tile','marble','travertine'];
  const validSurfaceMaterial=(m,label)=>{
    if(!m||typeof m!=='object'||Array.isArray(m))fail(label+'：表面材质无效');
    if(m.pattern!==undefined&&!patterns.includes(m.pattern))fail(label+'：未知程序纹理');
    for(const key of ['baseColor','accent','tint'])if(m[key]!==undefined&&!/^#[0-9a-fA-F]{6}$/.test(m[key]))fail(label+'：材质颜色无效');
    if(m.texture&&!raster(m.texture))fail(label+'：材质贴图需内嵌位图');
    for(const key of ['textureSize','textureBaseSize','repeat'])if(m[key]!==undefined&&!positive(m[key]))fail(label+'：材质尺度无效');
    if(m.rotation!==undefined&&!Number.isFinite(m.rotation))fail(label+'：材质角度无效');
    if(m.roughness!==undefined&&(!Number.isFinite(m.roughness)||m.roughness<0||m.roughness>1))fail(label+'：材质粗糙度无效');
  };
  for(const o of s.architecture)if(o.material)validSurfaceMaterial(o.material,o.id);
  for(const [sid,scheme]of Object.entries(s.schemes)){
    if(scheme.surfaceOverrides!==undefined){
      if(!scheme.surfaceOverrides||typeof scheme.surfaceOverrides!=='object'||Array.isArray(scheme.surfaceOverrides))fail(sid+'：表面方案无效');
      for(const [target,override]of Object.entries(scheme.surfaceOverrides)){
        if(!s.architecture.some(o=>o.id===target&&['floor','wall','ceiling'].includes(o.type)))fail(sid+'：表面引用不存在或类型无效');
        if(!override||Object.keys(override).some(k=>!['color','material'].includes(k)))fail(sid+'：表面覆盖只允许颜色和材质，禁止改变几何');
        if(!/^#[0-9a-fA-F]{6}$/.test(override.color))fail(sid+'：表面颜色无效');
        validSurfaceMaterial(override.material,target);
      }
    }
    for(const o of scheme.objects){
      if(o.material)validSurfaceMaterial(o.material,o.id);
      if(o.type!=='decor'&&!o.decorDetail)continue;
      const d=o.decorDetail;
      if(o.type!=='decor'||!d||d.version!=='surface-decor/1.0'||!surfaceStyles.includes(d.styleId)||!['artwork','plant','vase','books','tray','mirror','sculpture','panel','skirting','curtain'].includes(d.kind))fail(o.id+'：装饰类型、版本或风格无效');
      if(d.curtain!==undefined){const c=d.curtain;if(d.kind!=='curtain'||!c||typeof c!=='object'||Array.isArray(c))fail(o.id+'：窗帘参数无效');
       if(c.treatment!==undefined&&!['drape','roller','venetian'].includes(c.treatment))fail(o.id+'：窗帘类型无效');
       if(c.openness!==undefined&&(!Number.isFinite(c.openness)||c.openness<0||c.openness>1))fail(o.id+'：窗帘开合比例无效');
       if(c.folds!==undefined&&(!Number.isInteger(c.folds)||c.folds<8||c.folds>64))fail(o.id+'：窗帘褶数需8–64');
       if(c.sheer!==undefined&&typeof c.sheer!=='boolean')fail(o.id+'：纱帘开关无效');
       for(const key of ['color','sheerColor'])if(c[key]!==undefined&&!/^#[0-9a-fA-F]{6}$/.test(c[key]))fail(o.id+'：窗帘颜色无效');
      }
    }
  }
  // END SURFACE DECOR VALIDATION

  return s;
}
module.exports={validateScene};
