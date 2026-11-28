(() => {
  const workspace = document.querySelector('.planner');
  function showError(message, detail) {
    const box = document.createElement('div');
    box.style.cssText = 'grid-column:1/-1;background:white;padding:32px;border:1px solid #d9e3eb;border-radius:8px;color:#3d566a;align-self:start';
    const title = document.createElement('h2'); title.textContent = '场地规划工具尚未启动';
    const text = document.createElement('p'); text.textContent = message;
    const steps = document.createElement('p'); steps.textContent = '请完整解压文件夹，再双击“启动场地规划工具.cmd”。保持启动窗口开启，使用窗口显示的网址访问。';
    box.append(title, text, steps);
    if (detail) { const info = document.createElement('p'); info.textContent = '错误信息：' + detail; info.style.fontSize = '12px'; box.append(info); }
    if (location.protocol !== 'file:') {
      const retry = document.createElement('button');retry.textContent = '重新加载';retry.className = 'command';retry.onclick = () => location.reload();box.append(retry);
    }
    workspace.replaceChildren(box);
  }
  if (location.protocol === 'file:') {
    showError('直接打开 index.html 无法加载三维模块，请通过启动程序打开网页。');
    return;
  }
  import('./editor.js').catch(error => {
    console.error('Planner initialization failed:', error);
    showError('网页资源或三维视图加载失败。请确认文件完整，并使用新版 Edge / Chrome。', error.message);
  });
})();
