// 场地规划网页组装入口：校验场地工程 JSON，把本次主底图内嵌进 plan，再注入本次任务目录里的固定编辑器模板。
// 用法：node 组装网页.cjs <场地规划生成配置.json> <场地工程.json> <输出 index.html> [--check]
//   --check 只校验并补全场地工程，不写网页。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {pathToFileURL} = require('url');

const TASK_FORMAT = 'site-planning-task/1';
const MAX_PLAN_DATA_URL = 14000000;
// 模板里这两处文本由 build-desktop.cjs 构建时校验存在；它们位于以 JSON 字符串形式内嵌的 editor.js 源码中。
const STORAGE_KEY_SOURCE = "const key='site-planner-light-template-v1'";
const INITIAL_STATE_SOURCE = "try{const saved=JSON.parse(localStorage.getItem(key));state=valid(saved)?saved:empty();}catch{state=empty();}";

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function fail(message) {
    console.error('组装失败：' + message);
    process.exit(1);
}

function readJson(file, label) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        fail(`${label} 无法读取或不是合法 JSON：${error.message}`);
    }
}

function insideDirectory(dir, file) {
    const relative = path.relative(path.resolve(dir), path.resolve(file));
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** 模板把 editor.js 源码存成 JSON 字符串，注入代码需按 JSON 字符串内容转义，并避开 </script>。 */
function asEmbeddedSource(code) {
    return JSON.stringify(code).slice(1, -1).replace(/</g, '\\u003c');
}

function replaceOnce(text, search, replacement, label) {
    const first = text.indexOf(search);
    if (first < 0 || text.indexOf(search, first + search.length) >= 0)
        fail(`模板中的${label}未唯一命中，模板可能被改动，请回到配置页重新生成`);
    return text.slice(0, first) + replacement + text.slice(first + search.length);
}

async function main() {
    const args = process.argv.slice(2);
    const checkOnly = args.includes('--check');
    const [configPath, scenePath, outputPath] = args.filter(arg => arg !== '--check');
    if (!configPath || !scenePath || (!checkOnly && !outputPath))
        fail('用法：node 组装网页.cjs <场地规划生成配置.json> <场地工程.json> <输出 index.html> [--check]');
    for (const [value, label] of [[configPath, '配置'], [scenePath, '场地工程'], [outputPath, '输出网页']])
        if (value && !path.isAbsolute(value)) fail(`${label}路径必须是绝对路径：${value}`);

    const task = readJson(configPath, '生成配置');
    if (task.format !== TASK_FORMAT) fail(`生成配置版本不是 ${TASK_FORMAT}`);
    if (typeof task.outputDir !== 'string' || !path.isAbsolute(task.outputDir)) fail('生成配置缺少 outputDir');
    if (!insideDirectory(task.outputDir, scenePath)) fail('场地工程必须放在本次 outputDir 内');
    if (outputPath && !insideDirectory(task.outputDir, outputPath)) fail('输出网页必须放在本次 outputDir 内');
    if (outputPath && path.extname(outputPath).toLowerCase() !== '.html') fail('输出网页扩展名必须是 .html');

    const primary = task.primarySource;
    if (!primary || typeof primary.path !== 'string' || !fs.existsSync(primary.path)) fail('主底图不存在，请回到配置页重新生成');
    const planBytes = fs.readFileSync(primary.path);
    if (planBytes.length !== primary.bytes || sha256(planBytes) !== primary.sha256) fail('主底图内容已变化，请回到配置页重新生成');
    if (!/^image\/(png|jpeg|webp)$/.test(primary.mime)) fail('主底图只支持 PNG、JPG、WebP');
    if (!(primary.width > 0 && primary.height > 0)) fail('生成配置缺少主底图像素尺寸');

    const scene = readJson(scenePath, '场地工程');
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) fail('场地工程必须是对象');
    if (!scene.plan || typeof scene.plan !== 'object') fail('场地工程缺少 plan：必须写明底图实际总宽 plan.width（米）');
    // 底图由脚本按原始字节内嵌，AI 不必也不应手写 base64；名称和长宽比同样以本次主底图为准。
    const planUrl = `data:${primary.mime};base64,${planBytes.toString('base64')}`;
    if (planUrl.length >= MAX_PLAN_DATA_URL) fail('主底图过大，编辑器最多内嵌约 10 MB 的底图');
    scene.plan = {
        ...scene.plan,
        url: planUrl,
        name: primary.name,
        aspect: primary.width / primary.height,
        opacity: Number.isFinite(scene.plan.opacity) ? scene.plan.opacity : 0.48
    };
    scene.generation = {taskId: task.taskId, sourceFileId: primary.id, sourceSha256: primary.sha256};

    const modules = path.join(__dirname, '固定编辑器', 'modules');
    const {validGeometry} = await import(pathToFileURL(path.join(modules, 'valid-geometry.js')));
    const {validProductData} = await import(pathToFileURL(path.join(modules, 'product-workspace.js')));
    if (!validGeometry(scene))
        fail('场地工程不符合编辑器几何约束（version、root、对象字段、尺寸范围、轮廓自交或孔洞、道路 path/width、plan.width 5–2000 m 等），请对照 固定编辑器/场地工程规范.md 逐项检查');
    if (!validProductData(scene))
        fail('场地工程的展示或材质字段不合法（presentation.preset、enabledStyles、materialStyle、use、floorHeight 等），请对照 固定编辑器/场地工程规范.md 检查');
    const enabled = task.editorStyles && task.editorStyles.enabledStyles;
    if (scene.presentation && Array.isArray(enabled) && !enabled.includes(scene.presentation.preset))
        fail(`presentation.preset 必须是首页启用的风格之一：${enabled.join('、')}`);

    const sceneText = JSON.stringify(scene);
    fs.writeFileSync(scenePath, JSON.stringify(scene, null, 1));
    const counts = scene.objects.reduce((all, item) => ({...all, [item.type]: (all[item.type] || 0) + 1}), {});
    if (checkOnly) {
        console.log(JSON.stringify({ok: true, scene: scenePath, objects: scene.objects.length, counts}));
        return;
    }

    const templatePath = task.documents && task.documents.editorTemplate;
    if (typeof templatePath !== 'string' || !fs.existsSync(templatePath)) fail('本次任务目录缺少 场地编辑器模板.html');
    let html = fs.readFileSync(templatePath, 'utf8');
    // 本地存储键随场景内容变化：同一份网页保留用户编辑，重新生成后不会被旧编辑记录盖掉。
    const storageKey = 'site-planner-scene-' + sha256(sceneText).slice(0, 16);
    html = replaceOnce(html, STORAGE_KEY_SOURCE, asEmbeddedSource(`const key='${storageKey}'`), '存储键');
    html = replaceOnce(html, INITIAL_STATE_SOURCE, asEmbeddedSource(
        `const embedded=${sceneText};try{const saved=JSON.parse(localStorage.getItem(key));state=valid(saved)?saved:embedded;}catch{state=embedded;}`
    ), '初始场景');
    html = html.replace('<title>三维场地规划 · 可视化编辑</title>', () => `<title>${String(scene.name).replace(/[<>&"]/g, '')} · 三维场地规划</title>`);

    fs.mkdirSync(path.dirname(outputPath), {recursive: true});
    fs.writeFileSync(outputPath, html);
    console.log(JSON.stringify({ok: true, html: outputPath, bytes: Buffer.byteLength(html), objects: scene.objects.length, counts}));
}

main().catch(error => fail(error.stack || error.message));
