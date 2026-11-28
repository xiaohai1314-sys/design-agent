// Inline isometric SVGs: preserve button nodes, handlers, accessible names and shortcuts.
export function installModelToolIcons(){
 const cube='<path class="tool-top" d="m12 5 7 4-7 4-7-4Z"/><path class="tool-left" d="m5 9 7 4v8l-7-4Z"/><path class="tool-right" d="m12 13 7-4v8l-7 4Z"/>';
 const icons={
  select:'<path class="tool-top" d="m5 3 14 7-6 3-3 7Z"/><path class="tool-right" d="m13 13 4 7 3-2-4-6"/><path d="m5 3 8 10"/>',
  boxselect:'<path d="M4 4h3M10 4h3M4 4v3M4 10v3M4 16v1h1M16 4h1v1M17 8v2"/><path class="tool-top" d="m11 11 9 4-4 1.5-1.5 4Z"/><path d="m16 16 4 4"/>',
  translate:'<path class="tool-left" d="m9 11 4-2 4 2v5l-4 2-4-2Z"/><path d="M13 9V2m-3 3 3-3 3 3M9 15l-7 4m1-4-1 4 4 1m11-5 5 3m-4 1 4-1-1-4"/>',
  pushpull:'<path class="tool-top" d="m4 13 8-4 8 4-8 4Z"/><path class="tool-left" d="m4 13 8 4v5l-8-4Z"/><path class="tool-right" d="m12 17 8-4v5l-8 4Z"/><path d="M12 12V2m-3 3 3-3 3 3"/>',
  'draw-face-region':'<path class="tool-top" d="m3 10 12-6 7 5-12 7Z"/><path class="tool-left" d="m3 10 7 6v4l-7-6Z"/><path class="tool-right" d="m10 16 12-7v4l-12 7Z"/><path d="m7 10 7-3 4 2-7 4Z"/>',
  'draw-face-circle':'<path class="tool-left" d="M3 10v6c0 3 4 5 9 5s9-2 9-5v-6"/><ellipse class="tool-top" cx="12" cy="10" rx="9" ry="5"/><ellipse cx="12" cy="10" rx="5" ry="2.5"/><path d="M21 10v6"/>',
  'draw-face-polygon':'<path class="tool-top" d="m3 9 7-5 10 3 1 7-11 3Z"/><path class="tool-left" d="m3 9 7 8v5l-7-8Z"/><path class="tool-right" d="m10 17 11-3v5l-11 3Z"/><path d="m7 10 4-3 6 2 1 3-7 2Z"/>',
  rotate:cube+'<path d="M3 12C0 5 7 1 14 2m-3-1 3 1-2 3m9 7c3 7-4 11-11 10m3 1-3-1 2-3"/>',
  scale:cube+'<path d="m4 7-2-5m0 4V2h4m12 4 4-4m-4 0h4v4M5 19l-3 3m0-4v4h4"/>',
  orbit:cube+'<ellipse cx="12" cy="13" rx="11" ry="5" transform="rotate(-25 12 13)"/><path d="m20 5 2 3-4 1"/>',
  pan:'<path class="tool-right" d="m5 14 3 7h9l4-8V8c0-2-3-2-3 0V6c0-2-3-2-3 0V4c0-2-3-2-3 0v2c0-2-3-2-3 0v8L6 11c-2-1-3 1-1 3Z"/><path d="M12 6v6m3-6v6m3-4v5"/>',
  zoom:'<path class="tool-right" d="m16 16 6 5-2 2-5-6"/><circle class="tool-top" cx="10" cy="10" r="8"/><path d="m10 5 4 2v5l-4 3-4-3V7Zm-4 2 4 3 4-3m-4 3v5"/>'
 };
 for(const [id,paths]of Object.entries(icons)){
  const button=document.getElementById(id);if(!button)continue;
  const old=button.querySelector('svg,i[data-lucide]');if(!old)continue;
  const holder=document.createElement('span');holder.innerHTML='<svg class="model-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths+'</svg>';
  old.replaceWith(holder.firstElementChild);button.classList.add('model-tool-button');
 }
}
