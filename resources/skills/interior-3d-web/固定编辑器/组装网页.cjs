// Usage: node 组装网页.cjs 场景.json 新网页.html
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const hash=s=>crypto.createHash('sha256').update(s,'utf8').digest('hex');
function assemble(bundle,scene) {
  if(bundle.format!=='jzxz-frozen-editor/1'||bundle.engineVersion!=='jzxz-interior/1.0.0') throw Error('固定编辑器版本无效');
  for(const key of ['htmlTemplate','validatorSource']) if(hash(bundle[key])!==bundle.integrity[key]) throw Error('固定代码完整性校验失败：'+key);
  // Only locally trusted frozen code is executable. Scene JSON is data, never eval'd.
  const {validateScene}=require('./场景校验.cjs');
  if(hash(validateScene.toString())!==bundle.integrity.validatorSource) throw Error('本地校验器与固定版本不一致');
  validateScene(scene);
  const literal=JSON.stringify(scene).replace(/</g,'\\u003c');
  const mod=`export const STYLE_INFO=${JSON.stringify(Object.fromEntries(Object.entries(scene.schemes).map(([k,v])=>[k,{name:v.name}])))};\nexport const editorScene=()=>(${literal});\nexport ${bundle.validatorSource}`;
  let html=bundle.htmlTemplate;
  const replacements={__FROZEN_SCENE_MODULE__:'data:text/javascript;base64,'+Buffer.from(mod).toString('base64'),__FROZEN_SOURCE_IMAGE__:scene.source.imageData};
  for(const [token,value] of Object.entries(replacements)) {
    if(!html.includes(token)) throw Error('缺少固定注入槽：'+token);
    html=html.replaceAll(token,value);
  }
  return html;
}
if(require.main===module) {
  try {
    const [input,output]=process.argv.slice(2);
    if(!input||!output) throw Error('用法：node 组装网页.cjs 场景.json 新网页.html');
    if(path.extname(output).toLowerCase()!=='.html') throw Error('输出必须为 .html');
    const bundle=JSON.parse(fs.readFileSync(path.join(__dirname,'固定编辑器代码.json'),'utf8'));
    const scene=JSON.parse(fs.readFileSync(input,'utf8'));
    const html=assemble(bundle,scene);
    fs.writeFileSync(output,html,{encoding:'utf8',flag:'wx'});
    console.log('已生成独立三维网页：'+path.resolve(output));
    console.log('固定引擎 '+bundle.engineVersion+'；场景数据校验通过，不代表图纸几何验收通过。');
  } catch(e) { console.error(e.message);process.exitCode=1; }
}
module.exports={assemble,hash};
