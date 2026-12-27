import { describe, expect, it, vi } from 'vitest';
import { chatCompletionsEndpoint, completeReport, providerDefaults } from '../src/ai-client';
import { decryptApiKey, encryptApiKey } from '../src/credentials';

describe('API key storage', () => {
  it('encrypts keys before persistence and decrypts with the configured master secret', () => {
    const apiKey = 'provider-secret-for-test';
    const encrypted = encryptApiKey(apiKey, 'a-long-plugin-master-secret-for-tests');

    expect(encrypted).toMatch(/^v1:/);
    expect(encrypted).not.toContain(apiKey);
    expect(decryptApiKey(encrypted, 'a-long-plugin-master-secret-for-tests')).toBe(apiKey);
    expect(() => decryptApiKey(encrypted, 'wrong-master-secret')).toThrow('无法解密');
  });

  it('refuses to store an API key without a sufficiently strong master secret', () => {
    expect(() => encryptApiKey('secret', '')).toThrow('请先配置 credentialEncryptionSecret');
    expect(() => encryptApiKey('secret', 'too-short')).toThrow('至少 24 个字符');
  });
});

describe('OpenAI-compatible provider presets', () => {
  it('provides editable defaults for major domestic providers', () => {
    expect(providerDefaults('deepseek')).toEqual({
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-v4-flash',
    });
    expect(providerDefaults('qwen')).toMatchObject({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus',
    });
    expect(providerDefaults('zhipu')).toMatchObject({
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-5.2',
    });
  });

  it('appends the chat-completions path exactly once', () => {
    expect(chatCompletionsEndpoint('https://api.deepseek.com/')).toBe('https://api.deepseek.com/chat/completions');
    expect(chatCompletionsEndpoint('https://example.com/v1/chat/completions')).toBe('https://example.com/v1/chat/completions');
  });

  it('calls a compatible endpoint without exposing the key in payload or result', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init: init || {} });
      return new Response(JSON.stringify({
        model: 'mock-model',
        choices: [{ message: { content: '课堂总结正文' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const result = await completeReport({
      settings: {
        domainId: 'system',
        provider: 'custom',
        baseUrl: 'https://model.example/v1',
        model: 'mock-model',
        temperature: 0.4,
        enabled: true,
        updatedAt: new Date(),
        updatedBy: 2,
      },
      apiKey: 'unit-test-secret',
      prompt: { system: 'rules', user: 'facts' },
      timeoutMs: 5000,
      maxOutputTokens: 300,
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(requests[0].url).toBe('https://model.example/v1/chat/completions');
    expect((requests[0].init.headers as Record<string, string>).Authorization).toBe('Bearer unit-test-secret');
    expect(String(requests[0].init.body)).not.toContain('unit-test-secret');
    expect(JSON.parse(String(requests[0].init.body)).enable_thinking).toBeUndefined();
    expect(result).toMatchObject({ content: '课堂总结正文', totalTokens: 20 });
    expect(JSON.stringify(result)).not.toContain('unit-test-secret');
  });

  it('disables Qwen thinking for a custom compatible endpoint when configured off', async () => {
    let requestBody: Record<string, unknown> = {};
    const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify({
        model: 'qwen3.8-max-0902',
        choices: [{ finish_reason: 'stop', message: { content: '课堂总结正文' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    await completeReport({
      settings: {
        domainId: 'system', provider: 'custom', baseUrl: 'https://maas-api.aliyuncs.com/v1',
        model: 'qwen3.8-max-0902', temperature: 0.4, thinkingEnabled: false,
        enabled: true, updatedAt: new Date(), updatedBy: 2,
      },
      apiKey: 'unit-test-secret',
      prompt: { system: '规则', user: '事实' },
      timeoutMs: 5000,
      maxOutputTokens: 300,
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(requestBody.enable_thinking).toBe(false);
  });

  it('returns an explicit fallback reason when the provider truncates output', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      model: 'mock-model',
      choices: [{ finish_reason: 'length', message: { content: '未完整的建议' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    await expect(completeReport({
      settings: {
        domainId: 'system', provider: 'custom', baseUrl: 'https://model.example/v1',
        model: 'mock-model', temperature: 0.4, enabled: true, updatedAt: new Date(), updatedBy: 2,
      },
      apiKey: 'unit-test-secret',
      prompt: { system: '规则', user: '事实' },
      timeoutMs: 5000,
      maxOutputTokens: 128,
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toThrow('达到本次配置的 Token 上限');
  });

  it('returns an explicit message when the provider request times out', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
      const request = completeReport({
        settings: {
          domainId: 'system', provider: 'custom', baseUrl: 'https://model.example/v1',
          model: 'mock-model', temperature: 0.4, enabled: true, updatedAt: new Date(), updatedBy: 2,
        },
        apiKey: 'unit-test-secret',
        prompt: { system: '规则', user: '事实' },
        timeoutMs: 1000,
        maxOutputTokens: 128,
        fetchImpl: fetchImpl as typeof fetch,
      });
      const assertion = expect(request).rejects.toThrow('AI 接口请求超时');
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
