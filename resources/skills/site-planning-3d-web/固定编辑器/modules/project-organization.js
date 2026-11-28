// Keep project-wide operations separate from the selected object's inspector.
export function installProjectOrganization(api){
 const $=id=>document.getElementById(id),panel=$('panel-edit');
 const scope=$('whole').closest('.section');scope.id='selected-object-heading';
 scope.querySelector('.section-title').hidden=false;scope.querySelector('.section-title').firstChild.textContent='对象名称';scope.querySelector('#object-count')?.remove();scope.querySelector('.scope').hidden=true;
 const empty=document.createElement('div');empty.id='object-empty';empty.setAttribute('role','status');
 empty.innerHTML='<span class="object-empty-icon" aria-hidden="true">◇</span><p>请选择建筑、道路或绿地进行编辑</p>';panel.prepend(empty);
 panel.dataset.hasSelection=String(api.selection().length>0);
 const details=document.createElement('details');details.id='project-indicators';
 details.innerHTML='<summary>项目信息</summary>';details.open=true;const metrics=$('project-metrics');
 metrics.querySelector('.section-title').remove();metrics.hidden=false;details.append(metrics);
 $('fixed-project-content').append(details);

}
