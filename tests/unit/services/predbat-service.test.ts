import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { PredbatData } from '../../../src/PredbatData';
import { PredbatRestApiService } from '../../../src/services/predbat-service';
import { restApiBackoffMs, restApiRequestTimeoutMs } from '../../../src/constants';
import { sampleRawPlan } from '../helpers/predbat-plan';

const originalFetch = globalThis.fetch;

const okResponse = (): unknown => ({
  ok: true,
  status: 200,
  json: async () => ({ plan: sampleRawPlan(), yesterday: sampleRawPlan() })
});

let fetchMock: jest.Mock<(_url: string, _init?: RequestInit) => Promise<unknown>>;

const advance = async (milliseconds: number): Promise<void> => {
  await jest.advanceTimersByTimeAsync(milliseconds);
};

const consoleText = (spy: jest.SpiedFunction<typeof console.error>): string => spy.mock.calls
  .map((args) => args.map((arg) => typeof arg === 'string' ? arg : String(arg)).join(' '))
  .join('\n');

beforeEach(() => {
  jest.useFakeTimers();

  fetchMock = jest.fn<(_url: string, _init?: RequestInit) => Promise<unknown>>();
  (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
});

describe('PredbatRestApiService polling', () => {
  it('fetches immediately when asked to refresh', async () => {
    fetchMock.mockResolvedValue(okResponse());

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    service.refreshNow();
    await advance(0);

    expect(fetchMock).toHaveBeenCalledTimes(2);

    service.disconnect();
  });

  it('coalesces refresh requests while a fetch is in flight', async () => {
    let resolveFirst: (response: unknown) => void = () => {};
    const firstResponse = new Promise<unknown>((resolve) => {
      resolveFirst = resolve;
    });

    fetchMock
      .mockReturnValueOnce(firstResponse)
      .mockResolvedValue(okResponse());

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    service.refreshNow();
    service.refreshNow();

    resolveFirst(okResponse());
    await advance(0);

    expect(fetchMock).toHaveBeenCalledTimes(2);

    await advance(0);

    expect(fetchMock).toHaveBeenCalledTimes(2);

    service.disconnect();
  });

  it('backs off to one request per minute after three consecutive failures', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    await advance(2000);

    expect(fetchMock).toHaveBeenCalledTimes(3);

    await advance(restApiBackoffMs - 1000);

    expect(fetchMock).toHaveBeenCalledTimes(3);

    await advance(1000);

    expect(fetchMock).toHaveBeenCalledTimes(4);

    await advance(restApiBackoffMs - 1000);

    expect(fetchMock).toHaveBeenCalledTimes(4);

    service.disconnect();
  });

  it('abandons a request that never resolves and keeps polling', async () => {
    fetchMock
      .mockReturnValueOnce(new Promise<unknown>(() => {}))
      .mockRejectedValue(new TypeError('Failed to fetch'));

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(restApiRequestTimeoutMs + 1000);

    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);

    service.disconnect();
  });

  it('reports a non-2xx response with its status instead of a JSON parse error', async () => {
    const json = jest.fn();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      json
    });

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(0);

    expect(json).not.toHaveBeenCalled();

    const logged = consoleText(errorSpy);

    expect(logged).toContain('503');
    expect(logged).toContain('unreachable');
    expect(logged).not.toContain('SyntaxError');

    service.disconnect();
  });

  it('classifies an unauthorised response', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      json: jest.fn()
    });

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(0);

    expect(consoleText(errorSpy)).toContain('unauthorised (HTTP 401)');

    service.disconnect();
  });

  it('classifies a malformed JSON response', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      }
    });

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(0);

    expect(consoleText(errorSpy)).toContain('malformed response');

    service.disconnect();
  });

  it('resumes polling and delivers data once the API answers correctly again', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(okResponse());

    const dataCallback = jest.fn();
    const statusCallback = jest.fn();
    const service = new PredbatRestApiService(5052, dataCallback, async () => null, statusCallback);

    await advance(0);

    expect(statusCallback).toHaveBeenCalledWith(true, expect.stringContaining('unreachable'));

    await advance(2000);

    expect(dataCallback).not.toHaveBeenCalled();
    expect(statusCallback).toHaveBeenLastCalledWith(true, expect.stringContaining('unreachable'));

    await advance(restApiBackoffMs);

    expect(dataCallback).toHaveBeenCalledTimes(1);
    expect(dataCallback.mock.calls[0][0]).toBeInstanceOf(PredbatData);
    expect(statusCallback).toHaveBeenLastCalledWith(false, null);

    service.disconnect();
  });

  it('times out a hung iBoost history lookup and still delivers the plan', async () => {
    fetchMock.mockResolvedValue(okResponse());

    const dataCallback = jest.fn();
    const service = new PredbatRestApiService(5052, dataCallback, () => new Promise(() => {}));

    await advance(restApiRequestTimeoutMs + 1);

    expect(dataCallback).toHaveBeenCalledTimes(1);

    service.disconnect();
  });

  it('classifies an empty plan response as malformed', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => null
    });

    const service = new PredbatRestApiService(5052, jest.fn(), async () => null);

    await advance(0);

    const logged = consoleText(errorSpy);

    expect(logged).toContain('malformed plan payload');
    expect(logged).not.toContain('unreachable');

    service.disconnect();
  });

  it('marks a previously delivered plan stale when a refresh fails, then live on recovery', async () => {
    jest.setSystemTime(new Date(2026, 11, 2, 14, 10, 0));

    fetchMock
      .mockResolvedValueOnce(okResponse())
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(okResponse());

    const dataCallback = jest.fn();
    const statusCallback = jest.fn();
    const service = new PredbatRestApiService(5052, dataCallback, async () => null, statusCallback);

    await advance(0);

    expect(dataCallback).toHaveBeenCalledTimes(1);

    // The first successful fetch waits for the next half-hour boundary plus five seconds.
    await advance((20 * 60 * 1000) + 5000);

    expect(statusCallback).toHaveBeenCalledWith(true, expect.any(String));
    expect(dataCallback).toHaveBeenCalledTimes(1);

    // The five-minute update interval retries and recovers.
    await advance(5 * 60 * 1000);

    expect(dataCallback).toHaveBeenCalledTimes(2);
    expect(statusCallback).toHaveBeenLastCalledWith(false, null);

    service.disconnect();
  });

  it('gives up on an availability probe that never answers', async () => {
    fetchMock.mockReturnValue(new Promise<unknown>(() => {}));

    const available = PredbatRestApiService.restApiAvailable(5052);

    await advance(restApiRequestTimeoutMs + 1);

    await expect(available).resolves.toBe(false);
  });
});
