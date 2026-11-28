'use strict';
// Standalone task-config initializer for interior-3d-web in Design Agent Desktop.
// Usage:
//   node scripts/init_task.cjs --image <abs-image-path> --output-dir <abs-output-dir> [--styles ref_warm,nordic] [--ceiling 2.8]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function readImageDimensions(buf, mime) {
  if (mime === 'image/png' && buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (mime === 'image/webp' && buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  return { width: 1024, height: 1024 };
}

function detectMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  throw new Error('仅支持 PNG / JPG / WebP 户型底图：' + filePath);
}

function parseArgs(argv) {
  const opts = { styles: 'ref_warm', ceiling: 2.8 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--image') opts.image = argv[++i];
    else if (k === '--output-dir') opts.outputDir = argv[++i];
    else if (k === '--styles') opts.styles = argv[++i];
    else if (k === '--ceiling') opts.ceiling = Number(argv[++i]) || 2.8;
  }
  return opts;
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.image || !opts.outputDir) {
      throw new Error('用法：node scripts/init_task.cjs --image <绝对路径> --output-dir <绝对目录> [--styles ref_warm,nordic] [--ceiling 2.8]');
    }
    const imgPath = path.resolve(opts.image);
    const outDir = path.resolve(opts.outputDir);
    if (!fs.existsSync(imgPath)) throw new Error('底图不存在：' + imgPath);
    fs.mkdirSync(outDir, { recursive: true });

    const bytes = fs.readFileSync(imgPath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const mime = detectMime(imgPath);
    const { width, height } = readImageDimensions(bytes, mime);

    const styleConfigPath = path.join(__dirname, '..', '固定编辑器', '风格统一配置.json');
    const styleConfig = JSON.parse(fs.readFileSync(styleConfigPath, 'utf8'));
    const allStyles = new Map((styleConfig.styles || []).map(s => [s.id, s]));
    const requested = opts.styles.split(',').map(s => s.trim()).filter(Boolean);
    const schemeMap = requested.map(id => {
      const found = allStyles.get(id);
      return {
        uiStyleId: id,
        sceneSchemeId: id,
        label: found ? found.name : id,
        preset: Boolean(found)
      };
    });

    const taskId = 'interior-' + Date.now();
    const sourceId = 'plan-1';
    const primarySource = {
      id: sourceId,
      role: 'plan',
      kind: 'image',
      name: path.basename(imgPath),
      path: imgPath,
      mime,
      bytes: bytes.length,
      sha256,
      width,
      height,
      page: 1
    };

    const config = {
      format: 'interior-task/1.0',
      engineVersion: 'jzxz-interior/1.0.0',
      configurationVersion: '1.0',
      taskId,
      createdAt: new Date().toISOString(),
      outputDir: outDir,
      primarySource,
      attachments: [primarySource],
      config: {
        ceilingHeight: opts.ceiling,
        scalePolicy: 'estimate',
        selectedStyles: requested,
        defaultStyle: requested[0] || 'ref_warm'
      },
      schemeMap
    };

    const outConfig = path.join(outDir, '室内三维生成配置.json');
    fs.writeFileSync(outConfig, JSON.stringify(config, null, 2), 'utf8');
    console.log(JSON.stringify({ ok: true, configPath: outConfig, taskId, primarySource, styles: requested }, null, 2));
  } catch (err) {
    console.error(err.message || String(err));
    process.exitCode = 1;
  }
}
