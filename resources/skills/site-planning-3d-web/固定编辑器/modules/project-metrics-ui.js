export function renderProjectMetrics(m){
 const $=id=>document.getElementById(id),f=n=>Math.round(n).toLocaleString('zh-CN');
 const rows=[['建筑占地面积',f(m.footprint),'m²'],['估算建筑总面积',f(m.gfa),'m²'],['绿地面积',f(m.green),'m²'],['容积率',m.far===null?null:m.far.toFixed(2),''],['建筑密度',m.density===null?null:m.density.toFixed(1),'%'],['绿地率',m.greenRate===null?null:m.greenRate.toFixed(1),'%']];
 const html=rows.map(([label,value,unit])=>`<div><span>${label}</span><strong class="${value===null?'metric-pending':''}">${value===null?'待计算':value+(unit?' <small>'+unit+'</small>':'')}</strong></div>`).join('');
 $('metric-cards').innerHTML=html;if($('fixed-project-metrics'))$('fixed-project-metrics').innerHTML=html;
 const warning=$('site-area-warning');if(warning){const over=[];if(m.density>100)over.push('建筑密度');if(m.greenRate>100)over.push('绿地率');warning.hidden=!over.length;warning.textContent=over.join('、')+'超过100%，请检查项目用地面积及对象重叠。';}
}

export function installProjectMetrics(api,calculate){
 const $=id=>document.getElementById(id),panel=$('project-metrics'),input=$('site-area'),label=input.closest('label');
 label.classList.add('site-area-field');label.firstChild.textContent='项目用地面积';input.placeholder='输入面积';input.step='any';input.setAttribute('aria-describedby','site-area-error');
 const unit=document.createElement('span');unit.className='site-area-input';input.before(unit);unit.append(input);const suffix=document.createElement('span');suffix.textContent='m²';unit.append(suffix);panel.prepend(label);
 const error=document.createElement('p');error.id='site-area-error';error.className='metric-feedback';error.setAttribute('aria-live','polite');error.hidden=true;label.after(error);
 panel.querySelector('.source-note')?.remove();
 const warning=document.createElement('p');warning.id='site-area-warning';warning.className='metric-feedback metric-warning';warning.setAttribute('role','status');warning.hidden=true;panel.append(warning);
 const note=document.createElement('details');note.className='metric-method';note.innerHTML='<summary><span aria-hidden="true">ⓘ</span> 指标为方案估算，仅供参考</summary><p>用地面积按项目红线填写。建筑占地面积按建筑基础轮廓估算；建筑总面积按各建筑占地面积×估算层数汇总。绿地面积未扣除对象重叠，指标不作为报规依据。</p>';panel.append(note);
 function validate(){const raw=input.value.trim(),bad=input.validity.badInput||raw!==''&&(!Number.isFinite(Number(raw))||Number(raw)<1||Number(raw)>1e9);input.setAttribute('aria-invalid',String(bad));error.hidden=!bad;error.textContent=bad?'请输入1至1,000,000,000 m²之间的有效面积。':'';return{bad,value:raw===''?null:Number(raw)};}
 input.oninput=()=>{const v=validate(),s=api.state();renderProjectMetrics(calculate({...s,siteArea:v.bad||v.value===null?undefined:v.value}));};
 input.onchange=()=>{const v=validate();if(v.bad)return;const s=api.state();if((s.siteArea??null)===v.value)return;api.change(()=>{if(v.value===null)delete s.siteArea;else s.siteArea=v.value;});};
 input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();input.blur();}});
 return{sync(){if(document.activeElement!==input){input.value=api.state().siteArea??'';validate();}renderProjectMetrics(calculate(api.state()));}};
}
