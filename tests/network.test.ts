// A passing network failure must never be taken for "no terrain here": only a
// 404/403 means a USGS file does not exist. These tests fake fetch.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTiers, NoElevationError, NoStoreRangeClient, openTiff } from '../src/engine/dem-loader.ts';
import { MissingFileError, NetworkError } from '../src/engine/net.ts';

afterEach(() => { vi.unstubAllGlobals(); });

const bytes = (n: number, extra: Record<string, string> = {}) =>
  new Response(new Uint8Array(n), { status: 206, headers: { 'content-length': String(n), ...extra } });

function fakeFetch(...answers: (() => Response | Promise<Response>)[]) {
  const fn = vi.fn(async () => {
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    return next();
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const range = { headers: { Range: 'bytes=0-99' } };

describe('range client', () => {
  it('reports a 404 as a missing file, without retrying', async () => {
    const f = fakeFetch(() => new Response(null, { status: 404 }));
    await expect(new NoStoreRangeClient('https://x/a.tif').request(range)).rejects.toBeInstanceOf(MissingFileError);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries a failed request once, then reports a network error', async () => {
    const f = fakeFetch(() => { throw new TypeError('Load failed'); });
    await expect(new NoStoreRangeClient('https://x/b.tif').request(range)).rejects.toBeInstanceOf(NetworkError);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('recovers when the retry succeeds', async () => {
    fakeFetch(() => { throw new TypeError('Load failed'); }, () => bytes(100));
    const res = await new NoStoreRangeClient('https://x/c.tif').request(range);
    expect((await res.getData()).byteLength).toBe(100);
  });

  it('treats server errors as network errors', async () => {
    fakeFetch(() => new Response(null, { status: 503 }));
    await expect(new NoStoreRangeClient('https://x/d.tif').request(range)).rejects.toBeInstanceOf(NetworkError);
  });

  it('rejects a body cut short twice (no longer accepted on the second try)', async () => {
    // 60 bytes arrive although the headers promised 100: cut off in transit.
    const f = fakeFetch(() => bytes(60, { 'content-length': '100' }));
    await expect(new NoStoreRangeClient('https://x/e.tif').request(range)).rejects.toBeInstanceOf(NetworkError);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('accepts a short body at the end of the file', async () => {
    fakeFetch(() => bytes(60)); // Content-Length 60: the file ends there
    const res = await new NoStoreRangeClient('https://x/f.tif').request(range);
    expect((await res.getData()).byteLength).toBe(60);
  });
});

describe('opening a USGS tile', () => {
  it('remembers a file that does not exist', async () => {
    const f = fakeFetch(() => new Response(null, { status: 404 }));
    expect(await openTiff('https://x/missing.tif')).toBeNull();
    expect(await openTiff('https://x/missing.tif')).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('does not remember a network failure: the next query tries again', async () => {
    const f = fakeFetch(() => { throw new TypeError('Load failed'); });
    await expect(openTiff('https://x/flaky.tif')).rejects.toBeInstanceOf(NetworkError);
    await expect(openTiff('https://x/flaky.tif')).rejects.toBeInstanceOf(NetworkError);
    expect(f).toHaveBeenCalledTimes(4); // two attempts per query
  });
});

describe('loading elevation around a point', () => {
  it('says "outside coverage" when USGS has no file', async () => {
    fakeFetch(() => new Response(null, { status: 404 }));
    const err = await loadTiers(10.5, -150.5).catch((e) => e);
    expect(err).toBeInstanceOf(NoElevationError);
    expect(err.reason).toBe('coverage');
  });

  it('says "download failed" when the network is down, not "outside coverage"', async () => {
    fakeFetch(() => { throw new TypeError('Load failed'); });
    const err = await loadTiers(11.5, -151.5).catch((e) => e);
    expect(err).toBeInstanceOf(NoElevationError);
    expect(err.reason).toBe('network');
  });
});
