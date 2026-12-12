// KTX2（Basis Universal）编码：用 ktx2-encoder 的 wasm 编码器，在 worker 线程里跑，不阻塞 Core。
// 颜色贴图用 ETC1S（体积小），法线贴图用 UASTC + Zstandard（质量高）；都生成 mip。
import { Worker } from 'node:worker_threads';
import type { Rgba } from '@aige/asset-convert';

const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
let enc = null;
parentPort.on('message', async (m) => {
  try {
    enc = enc || await import(workerData.encoderUrl);
    const data = new Uint8Array(m.data);
    const out = await enc.encodeToKTX2(data, Object.assign({}, m.options, { imageDecoder: async () => ({ width: m.width, height: m.height, data }) }));
    parentPort.postMessage({ id: m.id, ok: true, bytes: out });
  } catch (e) {
    parentPort.postMessage({ id: m.id, ok: false, error: String((e && e.message) || e) });
  }
});
`;

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void }>();
let unavailable: string | null = null;

/** 编码器是否可用；不可用时返回原因（产物会保留原图） */
export function ktx2Unavailable(): string | null {
  if (unavailable !== null) return unavailable || null;
  try { encoderUrl(); unavailable = ''; } catch (e) { unavailable = '找不到 KTX2 编码器（ktx2-encoder）：' + (e as Error).message; }
  return unavailable || null;
}

function encoderUrl(): string {
  return import.meta.resolve('ktx2-encoder');
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(WORKER, { eval: true, workerData: { encoderUrl: encoderUrl() }, stdout: true, stderr: true });
  w.stdout.resume(); // 编码器会往 stdout 打调试信息，丢掉
  w.stderr.resume();
  w.unref();
  w.on('message', (m: { id: number; ok: boolean; bytes?: Uint8Array; error?: string }) => {
    const p = waiting.get(m.id);
    if (!p) return;
    waiting.delete(m.id);
    if (m.ok) p.resolve(new Uint8Array(m.bytes!)); else p.reject(new Error(m.error));
  });
  w.on('error', (e: Error) => { for (const p of waiting.values()) p.reject(e); waiting.clear(); worker = null; });
  w.on('exit', () => { worker = null; });
  worker = w;
  return w;
}

export interface Ktx2Options { mode: 'etc1s' | 'uastc'; srgb: boolean; normalMap: boolean }

export function encodeKtx2(img: Rgba, o: Ktx2Options): Promise<Uint8Array> {
  const id = ++seq;
  const options = o.mode === 'uastc'
    ? { isUASTC: true, needSupercompression: true, uastcLDRQualityLevel: 1, generateMipmap: true, isKTX2File: true, isNormalMap: o.normalMap, isPerceptual: o.srgb, isSetKTX2SRGBTransferFunc: o.srgb }
    : { isUASTC: false, qualityLevel: 128, compressionLevel: 2, generateMipmap: true, isKTX2File: true, isPerceptual: o.srgb, isSetKTX2SRGBTransferFunc: o.srgb };
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    const data = img.data.slice().buffer;
    getWorker().postMessage({ id, width: img.width, height: img.height, data, options }, [data]);
  });
}

export async function closeKtx2(): Promise<void> {
  const w = worker;
  worker = null;
  if (w) await w.terminate();
}
