import { redactSecrets, validateLlmBaseUrl } from '../security.js';
import type { AgentUsageMetrics } from './types.js';
import {
  addUsage, buildAnthropicMessagesUrl, fetchWithRetry, inferVendorLabel,
  isAnthropicProtocolUrl, LiveStreamLogBuffer, normalizeOpenAiCompatibleBaseUrl,
  readSseDataLines, type LlmProtocol,
} from './llm-transport.js';
import { hasUnclosedFencedFileBlock } from './output-parser.js';

export interface LlmConnectivityTestResult {
  ok: boolean;
  runnerId: string;
  vendor: string;
  protocol: LlmProtocol;
  endpointUrl: string;
  model: string;
  latencyMs: number;
  replySnippet?: string;
  error?: string;
}

export interface ProviderCallParams {
  runnerId: string;
  provider: LlmProtocol;
  apiKey: string;
  baseUrl: string;
  model: string;
  system: string;
  user: string;
  signal?: AbortSignal;
  onLog?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  jsonMode?: boolean;
  reasoningEffort?: 'low' | 'medium';
}

export async function testProviderConnection(params: {
  runnerId: string;
  provider: LlmProtocol;
  requiresApiKey: boolean;
  apiKey: string;
  rawBaseUrl: string;
  model: string;
}): Promise<LlmConnectivityTestResult> {
  const { runnerId, provider, requiresApiKey, apiKey, rawBaseUrl, model } = params;
  const protocol: LlmProtocol = provider === 'openai' && isAnthropicProtocolUrl(rawBaseUrl) ? 'anthropic' : provider;
  const vendor = inferVendorLabel(protocol, rawBaseUrl);
  const t0 = Date.now();
  let endpointUrl = rawBaseUrl;
  const result = (ok: boolean, extra: Partial<LlmConnectivityTestResult>): LlmConnectivityTestResult => ({
    ok, runnerId, vendor, protocol, endpointUrl, model, latencyMs: Date.now() - t0, ...extra,
  });
  if (requiresApiKey && !apiKey) return result(false, { latencyMs: 0, error: '请先填入 API Key 再测试连通性' });

  try {
    if (protocol === 'openai' || protocol === 'ollama') {
      endpointUrl = `${normalizeOpenAiCompatibleBaseUrl(rawBaseUrl)}/chat/completions`;
      const res = await fetchWithRetry(
        endpointUrl,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: 'Reply with OK' }] }),
        },
        { maxRetries: 0, timeoutMs: 25_000, streamMode: true, label: `${runnerId}:ping` }
      );
      if (!res.ok) return result(false, { error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}` });
      let snippet = '';
      if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        try {
          while (!snippet) {
            const { done, value } = await Promise.race([
              reader.read(),
              new Promise<never>((_, rej) => setTimeout(() => rej(new Error('等待首个流式 Token 超时 (20s)')), 20_000)),
            ]);
            if (done) break;
            buf += dec.decode(value, { stream: true });
            for (const l of buf.split('\n')) {
              if (!l.trim().startsWith('data:')) continue;
              const p = l.trim().slice(5).trim();
              if (!p || p === '[DONE]') continue;
              try {
                const j = JSON.parse(p) as { error?: { message?: string }; choices?: { delta?: { content?: string; reasoning_content?: string }; message?: { content?: string } }[] };
                if (j.error?.message) throw new Error(j.error.message);
                const tok = j.choices?.[0]?.delta?.content || j.choices?.[0]?.delta?.reasoning_content || j.choices?.[0]?.message?.content || '';
                if (tok.trim()) { snippet = tok.trim().slice(0, 60); break; }
              } catch (e) { if (e instanceof Error && !e.message.includes('JSON')) throw e; }
            }
          }
        } finally { void reader.cancel().catch(() => {}); }
      } else {
        const j = (await res.json()) as { error?: { message?: string }; choices?: { message?: { content?: string; reasoning_content?: string } }[] };
        if (j.error?.message) throw new Error(j.error.message);
        snippet = (j.choices?.[0]?.message?.content || j.choices?.[0]?.message?.reasoning_content || 'OK').trim().slice(0, 60);
      }
      return result(true, { replySnippet: snippet || 'SSE Stream Connected' });
    }

    if (protocol === 'anthropic') {
      endpointUrl = buildAnthropicMessagesUrl(rawBaseUrl);
      const body = JSON.stringify({ model, max_tokens: 32, messages: [{ role: 'user', content: 'Reply with OK' }] });
      const send = (authBearer: boolean) =>
        fetchWithRetry(
          endpointUrl,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', ...(authBearer ? { authorization: `Bearer ${apiKey}` } : {}) },
            body,
          },
          { maxRetries: 0, timeoutMs: 25_000, label: `${runnerId}:ping` }
        );
      let res = await send(false);
      if ((res.status === 401 || res.status === 403) && !/anthropic\.com/i.test(endpointUrl)) res = await send(true);
      return res.ok ? result(true, { replySnippet: 'Anthropic Messages Connected' }) : result(false, { error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}` });
    }

    endpointUrl = `${validateLlmBaseUrl(rawBaseUrl).replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetchWithRetry(
      `${endpointUrl}?key=${encodeURIComponent(apiKey)}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }] }) },
      { maxRetries: 0, timeoutMs: 25_000, label: `${runnerId}:ping` }
    );
    return res.ok ? result(true, { replySnippet: 'Gemini Connected' }) : result(false, { error: `HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 320)}` });
  } catch (err) {
    return result(false, { error: redactSecrets(err instanceof Error ? err.message : String(err)) });
  }
}

async function callSingleTurn(
  params: ProviderCallParams,
  conversation: { role: 'user' | 'assistant'; content: string }[],
  overrideReasoningEffort?: 'low' | 'medium'
): Promise<{ text: string; finishReason: string | null; reasoningChars: number; usage: AgentUsageMetrics }> {
  const { runnerId, provider, apiKey, baseUrl, model, system, signal, onLog, jsonMode } = params;
  const reasoningEffort = overrideReasoningEffort ?? params.reasoningEffort;
  const isLocal = provider === 'ollama';
  const proto: LlmProtocol = provider === 'openai' && isAnthropicProtocolUrl(baseUrl) ? 'anthropic' : provider;
  const promptChars = system.length + conversation.reduce((a, m) => a + m.content.length, 0);
  const mkUsage = (inTok: number, outTok: number, textLen: number, inRate: number, outRate: number): AgentUsageMetrics => {
    const i = inTok || Math.ceil(promptChars / 4);
    const o = outTok || Math.ceil(textLen / 4);
    return { inputTokens: i, outputTokens: o, estimatedCostUsd: isLocal ? 0 : Number(((i * inRate + o * outRate) / 1_000_000).toFixed(4)) };
  };

  if (proto === 'openai' || proto === 'ollama') {
    const cleanBase = normalizeOpenAiCompatibleBaseUrl(baseUrl);
    const vendor = inferVendorLabel(proto, cleanBase);
    const isReasoner = /reasoner|\br1\b|qwq|thinking|ark-code/i.test(model);
    const defaultMaxTokens = isReasoner ? 32768 : 16384;
    const maxTokens = Math.max(4096, Number(process.env.OPENAI_MAX_TOKENS ?? defaultMaxTokens) || defaultMaxTokens);
    const msgs = [{ role: 'system', content: system }, ...conversation];
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
    const post = (body: Record<string, unknown>) =>
      fetchWithRetry(`${cleanBase}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, { signal, onLog, streamMode: true, label: runnerId });

    const reasoningOpt =
      !isLocal && (/volces\.com|\/api\/plan\/v3/i.test(cleanBase) || /ark|seed|doubao/i.test(model) || isReasoner)
        ? { reasoning_effort: reasoningEffort ?? 'low' }
        : {};
    let res = await post({
      model, stream: true, messages: msgs,
      ...(!isLocal ? { max_tokens: maxTokens, stream_options: { include_usage: true } } : {}),
      ...reasoningOpt,
      ...(jsonMode && !isReasoner ? { response_format: { type: 'json_object' } } : {}),
    });
    if (res.status === 400 || res.status === 422) {
      res = await post({
        model, stream: true, messages: msgs,
        ...(!isLocal ? { max_tokens: maxTokens } : {}),
        ...reasoningOpt,
      });
    }
    if ((res.status === 400 || res.status === 422) && !isLocal && maxTokens > 16384) {
      res = await post({ model, stream: true, max_tokens: 16384, messages: msgs, ...reasoningOpt });
    }
    if (res.status === 400 || res.status === 422) res = await post({ model, stream: true, ...(isLocal ? {} : { max_tokens: 16384 }), messages: msgs });
    if (res.status === 400 || res.status === 422) res = await post({ model, stream: true, ...(isLocal ? {} : { max_tokens: 8192 }), messages: msgs });
    if (res.status === 400 || res.status === 422) res = await post({ model, stream: true, messages: msgs });
    if (!res.ok) throw new Error(`${isLocal ? 'Ollama/Local' : vendor} API error ${res.status}: ${redactSecrets(await res.text())}`);

    if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      let text = '', finishReason: string | null = null, inTok = 0, outTok = 0, reasoningChars = 0, streamErr: string | null = null;
      const logBuf = new LiveStreamLogBuffer(onLog);
      await readSseDataLines(res, (data) => {
        if (!data || data === '[DONE]') return;
        try {
          const c = JSON.parse(data) as { error?: { message?: string }; choices?: { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string }; message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
          if (c.error?.message) { streamErr = `${vendor} stream error: ${redactSecrets(c.error.message)}`; return; }
          const ch = c.choices?.[0];
          if (ch?.finish_reason) finishReason = ch.finish_reason;
          if (ch?.delta?.reasoning_content) {
            reasoningChars += ch.delta.reasoning_content.length;
            logBuf.pushReasoning(ch.delta.reasoning_content);
          }
          const piece = ch?.delta?.content ?? ch?.message?.content ?? '';
          if (piece) { text += piece; logBuf.pushContent(piece); }
          if (c.usage) { inTok = c.usage.prompt_tokens ?? inTok; outTok = c.usage.completion_tokens ?? outTok; }
        } catch { /* ignore malformed SSE chunk */ }
      }, { signal });
      logBuf.flush();
      if (streamErr) throw new Error(streamErr);
      return { text, finishReason, reasoningChars, usage: mkUsage(inTok, outTok, text.length, 2, 8) };
    }
    const j = (await res.json()) as { error?: { message?: string }; choices?: { finish_reason?: string | null; message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (j.error?.message) throw new Error(`${vendor} API error: ${redactSecrets(j.error.message)}`);
    const text = j.choices?.[0]?.message?.content ?? '';
    return { text, finishReason: j.choices?.[0]?.finish_reason ?? null, reasoningChars: 0, usage: mkUsage(j.usage?.prompt_tokens ?? 0, j.usage?.completion_tokens ?? 0, text.length, 2, 8) };
  }

  if (proto === 'anthropic') {
    const url = buildAnthropicMessagesUrl(baseUrl);
    const vendor = inferVendorLabel('anthropic', baseUrl);
    const body = JSON.stringify({ model, max_tokens: Math.max(4096, Number(process.env.ANTHROPIC_MAX_TOKENS ?? 16384) || 16384), stream: true, system, messages: conversation });
    const send = (bearer: boolean) =>
      fetchWithRetry(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', ...(bearer ? { authorization: `Bearer ${apiKey}` } : {}) },
        body,
      }, { signal, onLog, streamMode: true, label: runnerId });
    let res = await send(false);
    if ((res.status === 401 || res.status === 403) && !/anthropic\.com/i.test(url)) res = await send(true);
    if (!res.ok) throw new Error(`${vendor} API error ${res.status}: ${redactSecrets(await res.text())}`);

    if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      let text = '', finishReason: string | null = null, inTok = 0, outTok = 0, reasoningChars = 0;
      const logBuf = new LiveStreamLogBuffer(onLog);
      await readSseDataLines(res, (data) => {
        if (!data || data === '[DONE]') return;
        try {
          const ev = JSON.parse(data) as { type?: string; message?: { usage?: { input_tokens?: number } }; delta?: { text?: string; thinking?: string; stop_reason?: string | null }; usage?: { output_tokens?: number } };
          if (ev.type === 'message_start' && ev.message?.usage?.input_tokens) inTok = ev.message.usage.input_tokens;
          else if (ev.type === 'content_block_delta') {
            if (ev.delta?.thinking) { reasoningChars += ev.delta.thinking.length; logBuf.pushReasoning(ev.delta.thinking); }
            if (ev.delta?.text) { text += ev.delta.text; logBuf.pushContent(ev.delta.text); }
          } else if (ev.type === 'message_delta') {
            if (ev.delta?.stop_reason) finishReason = ev.delta.stop_reason;
            if (ev.usage?.output_tokens) outTok = ev.usage.output_tokens;
          }
        } catch { /* ignore */ }
      }, { signal });
      logBuf.flush();
      return { text, finishReason, reasoningChars, usage: mkUsage(inTok, outTok, text.length, 3, 15) };
    }
    const j = (await res.json()) as { stop_reason?: string | null; content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    const text = j.content?.find((b) => b.type === 'text')?.text ?? '';
    return { text, finishReason: j.stop_reason ?? null, reasoningChars: 0, usage: mkUsage(j.usage?.input_tokens ?? 0, j.usage?.output_tokens ?? 0, text.length, 3, 15) };
  }

  const url = `${validateLlmBaseUrl(baseUrl).replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: conversation.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: 16384, ...(jsonMode ? { responseMimeType: 'application/json' } : {}) },
    }),
  }, { signal, onLog, streamMode: true, label: runnerId });
  if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${redactSecrets(await res.text())}`);

  let text = '', finishReason: string | null = null, inTok = 0, outTok = 0;
  if ((res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
    const logBuf = new LiveStreamLogBuffer(onLog);
    await readSseDataLines(res, (data) => {
      if (!data || data === '[DONE]') return;
      try {
        const c = JSON.parse(data) as { candidates?: { finishReason?: string | null; content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } };
        const cand = c.candidates?.[0];
        if (cand?.finishReason) finishReason = cand.finishReason;
        const piece = cand?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        if (piece) { text += piece; logBuf.pushContent(piece); }
        if (c.usageMetadata) { inTok = c.usageMetadata.promptTokenCount ?? inTok; outTok = c.usageMetadata.candidatesTokenCount ?? outTok; }
      } catch { /* ignore */ }
    }, { signal });
    logBuf.flush();
  } else {
    const rawJson = await res.json();
    for (const it of (Array.isArray(rawJson) ? rawJson : [rawJson]) as { candidates?: { finishReason?: string | null; content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }[]) {
      text += it.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      finishReason = it.candidates?.[0]?.finishReason ?? finishReason;
      inTok = it.usageMetadata?.promptTokenCount ?? inTok;
      outTok = it.usageMetadata?.candidatesTokenCount ?? outTok;
    }
  }
  return { text, finishReason, reasoningChars: 0, usage: mkUsage(inTok, outTok, text.length, 1.25, 10) };
}

export async function callLlmProvider(params: ProviderCallParams): Promise<{ text: string; usage: AgentUsageMetrics }> {
  let conv: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: params.user }];
  let combined = '';
  let totalUsage: AgentUsageMetrics = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  let recoveredEmptyReasoning = false;
  let forceLowEffort = false;

  for (let turn = 0; turn <= 2; turn++) {
    const r = await callSingleTurn(params, conv, forceLowEffort ? 'low' : undefined);
    totalUsage = addUsage(totalUsage, r.usage);
    if (!r.text.trim() && r.reasoningChars > 0 && !recoveredEmptyReasoning && turn < 2) {
      recoveredEmptyReasoning = true;
      forceLowEffort = true;
      params.onLog?.(`\n⚠ 模型本轮将全部输出额度耗尽于思考过程（思考 ${r.reasoningChars} 字，未输出正文），已自动收紧思考预算并重新生成…\n`, 'stdout');
      conv = [{
        role: 'user',
        content: `${params.user}\n\n[CRITICAL OUTPUT BUDGET]: Your previous attempt spent all output tokens inside thinking/reasoning and emitted 0 characters of answer. Keep thinking under 5 short lines and IMMEDIATELY output the complete deliverable files using SUMMARY: ... and <<<FILE: path>>>...<<<END_FILE>>>.`,
      }];
      continue;
    }
    combined += r.text;
    const hitCeiling = ['length', 'max_tokens', 'MAX_TOKENS'].includes(r.finishReason ?? '') || hasUnclosedFencedFileBlock(combined);
    if (!hitCeiling || !r.text.trim() || turn === 2) break;
    params.onLog?.(`\n↻ 内容较长，已触发自动无缝续写 (${turn + 1}/2)…\n`, 'stdout');
    conv.push(
      { role: 'assistant', content: r.text },
      { role: 'user', content: 'Your previous output reached max_tokens and was cut off mid-stream. Continue outputting IMMEDIATELY from the exact character where you stopped. Do NOT repeat earlier text and do NOT add any preamble.' }
    );
  }
  return { text: combined || (params.jsonMode ? '{}' : ''), usage: totalUsage };
}
