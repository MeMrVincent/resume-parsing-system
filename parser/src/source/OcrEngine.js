'use strict';

/**
 * V4 pure Node.js local offline OCR engine (powered by tesseract.js + pdf-parse screenshot rendering)
 *
 * Capabilities:
 *   1. Standalone resume image recognition for .jpg/.jpeg/.png/.bmp/.webp/.tif/.tiff/.gif (default: chi_sim+jpn+eng)
 *   2. Scanned/outlined PDFs (rendered page-by-page to PNG via pdf-parse getScreenshot())
 *   3. Image-only embedded .docx files (automatically extracts and recognizes word/media/* images)
 *   4. Local cache support (.models/tesseract/*.traineddata) for offline reuse without internet downloads
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_CACHE_DIR = path.join(DEFAULT_ROOT, '.models', 'tesseract');
const DEFAULT_LANGS = process.env.RESUME_OCR_LANGS || 'chi_sim+jpn+eng';
const MEDIA_IMG_RE = /^word\/media\/.+\.(?:png|jpe?g|bmp|tiff?|webp)$/i;

/**
 * Clean extra spaces between CJK characters and around full-width digits/punctuation in OCR output
 * @param {string} raw
 * @returns {string}
 */
function normalizeOcrText(raw) {
  let t = String(raw || '').replace(/\r\n?/g, '\n');
  // Remove single spaces inserted by OCR between CJK characters (keep spaces between English words and tabs)
  t = t.replace(/(?<=[\u4e00-\u9fff\u3041-\u30fa])[ \t]+(?=[\u4e00-\u9fff\u3041-\u30fa])/g, '');
  // Tighten spacing around digits, Chinese date/age units, and colons
  t = t.replace(/(\d)[ \t]+(?=[年月日岁歳])/g, '$1');
  t = t.replace(/(?<=[年月日岁歳])[ \t]+(\d)/g, '$1');
  t = t.replace(/(?<=[\u4e00-\u9fff\u3041-\u30fa])[ \t]+(?=[，。；：！？、）])/g, '');
  t = t.replace(/(?<=[，。；：！？、（])[ \t]+(?=[\u4e00-\u9fff\u3041-\u30fa\d])/g, '');
  t = t.replace(/[ \t]+([：:])/g, '$1');
  t = t.replace(/([：:])[ \t]+(?=[\u4e00-\u9fff\u3041-\u30fa\d])/g, '$1');
  return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Check whether text extracted from a PDF is too short or only contains page markers (needs OCR)
 * @param {string} text
 * @param {number} [threshold=80]
 * @returns {boolean}
 */
function isLowTextPdf(text, threshold = 80) {
  const cleaned = String(text || '')
    .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, '')
    .replace(/\s+/g, '');
  return cleaned.length < threshold;
}

/**
 * Filter out image paths that are clearly not resumes (static assets, WeChat misc images, ID photos, personal photos, etc.)
 * @param {string} filePath
 * @returns {boolean}
 */
function isLikelyNonResumeImage(filePath) {
  const p = String(filePath || '');
  if (/[\\/](?:[^\\/]+\.files|__MACOSX)[\\/]/i.test(p)) return true;
  if (/[\\/][^\\/]*(?:请求书|流水|社保|个税|作品)[^\\/]*[\\/]/i.test(p)) return true;
  if (path.extname(p).toLowerCase() === '.gif') return true;
  const bn = path.basename(p);
  if (/(?:证件照|生活照|工作照|头像|一寸|照片|相片|件照|证书|毕业证|学位证|logo|icon|banner|qrcode|二维码|税金|流水|展板|海报|请求书|发票|营业执照|身份证|微信图片|qq图片|wxwork|webwxgetmsgimg|图片\d+|无标题|^(?:DSC|DSCF|HIMG|IMG)[\d_]|^\d{8}_\d{6})/i.test(bn)) {
    return true;
  }
  try {
    const st = fs.statSync(p);
    // Tiny images (<15KB) are usually icons or decorative elements; skip meaningless OCR
    if (st.isFile() && st.size < 15 * 1024) return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * Create a reusable lazy-loaded Tesseract OCR runner
 * @param {object} [opts]
 * @param {string} [opts.langs]
 * @param {string} [opts.cachePath]
 * @param {number} [opts.scale] PDF render scale factor (default: 2.0)
 * @param {number} [opts.maxPages] Maximum PDF pages to OCR (default: 10)
 * @returns {{ ocrFn: Function, close: Function }}
 */
function createOcrRunner(opts = {}) {
  const langs = opts.langs || DEFAULT_LANGS;
  const cachePath = path.resolve(opts.cachePath || DEFAULT_CACHE_DIR);
  const scale = opts.scale || 2.0;
  const maxPages = opts.maxPages || 10;

  let workerPromise = null;

  async function getWorker() {
    if (!workerPromise) {
      workerPromise = (async () => {
        fs.mkdirSync(cachePath, { recursive: true });
        const { createWorker } = require('tesseract.js');
        const langList = langs.split('+').map(x => x.trim()).filter(Boolean);
        const allCached = langList.length > 0 && langList.every(l => fs.existsSync(path.join(cachePath, `${l}.traineddata`)));
        const workerOpts = {
          cachePath,
          logger: opts.logger || (() => {}),
        };
        if (allCached) {
          workerOpts.cacheMethod = 'readOnly';
        }
        return createWorker(langs, 1, workerOpts);
      })();
    }
    return workerPromise;
  }

  async function recognizeImageBuf(bufOrPath) {
    const worker = await getWorker();
    const res = await worker.recognize(bufOrPath);
    return normalizeOcrText(res?.data?.text || '');
  }

  async function ocrPdf(srcPath) {
    const { PDFParse } = require('pdf-parse');
    const buf = fs.readFileSync(srcPath);
    const parser = new PDFParse({ data: buf, verbosity: 0 });
    try {
      const ss = await parser.getScreenshot({ scale });
      const pages = (ss?.pages || []).slice(0, maxPages);
      const out = [];
      for (const p of pages) {
        if (!p?.data) continue;
        const txt = await recognizeImageBuf(Buffer.from(p.data));
        if (txt) out.push(txt);
      }
      return out.join('\n').trim();
    } finally {
      if (typeof parser.destroy === 'function') await parser.destroy();
    }
  }

  async function ocrDocxMedia(srcPath) {
    const { readZipEntries } = require('./SourceTextExtractor');
    const zip = readZipEntries(srcPath);
    const imgEntries = zip.names.filter(n => MEDIA_IMG_RE.test(n)).sort();
    const out = [];
    for (const name of imgEntries.slice(0, maxPages)) {
      const imgBuf = zip.readEntry(name);
      if (imgBuf.length < 10 * 1024) continue;
      const txt = await recognizeImageBuf(imgBuf);
      if (txt) out.push(txt);
    }
    return out.join('\n').trim();
  }

  async function ocrFn(srcPath, kind) {
    if (kind === 'pdf') return ocrPdf(srcPath);
    if (kind === 'docx_media') return ocrDocxMedia(srcPath);
    return recognizeImageBuf(srcPath);
  }

  async function close() {
    if (workerPromise) {
      const w = await workerPromise;
      workerPromise = null;
      await w.terminate();
    }
  }

  return { ocrFn, close, recognizeImageBuf, ocrPdf, ocrDocxMedia };
}

module.exports = {
  DEFAULT_CACHE_DIR,
  DEFAULT_LANGS,
  normalizeOcrText,
  isLowTextPdf,
  isLikelyNonResumeImage,
  createOcrRunner,
};
