import type { UnifiedModel } from "../types";

export const ACER_NPU_MODEL_ID = "acer-local-npu";
const DEFAULT_LOCAL_ENDPOINT = "http://127.0.0.1:18765/v1";

export interface LocalNpuBridgeState {
  available: boolean;
  endpoint: string;
  activeModelId: string | null;
  device: string;
  fromDesktopApp: boolean;
}

export function isLocalProxyUrl(url?: string | null): boolean {
  if (!url) return false;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url.trim());
}

export function readUrlLocalEndpoint(): { endpoint: string; device: string; fromDesktopApp: boolean } | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const ep = params.get("localEndpoint") || params.get("local_api");
    if (ep && isLocalProxyUrl(ep)) {
      const hasNpu = params.get("hasNpu") === "1" || params.get("hasNpu") === "true";
      return {
        endpoint: ep.trim().replace(/\/$/, ""),
        device: hasNpu ? "NPU" : "CPU",
        fromDesktopApp: true,
      };
    }
  } catch { }
  return null;
}

/**
 * Quietly probes the local OpenVINO NPU Proxy with a short timeout.
 * Never throws and never affects normal web browser sessions when the desktop app is not running.
 */
export async function probeLocalOpenVinoProxy(
  preferredEndpoint?: string,
  fromDesktopApp = false
): Promise<LocalNpuBridgeState | null> {
  const endpoint = (preferredEndpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/$/, "");
  if (!isLocalProxyUrl(endpoint)) return null;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1400);

  try {
    const res = await fetch(`${endpoint}/sidecar/status`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || !data.proxyActive) return null;

    return {
      available: true,
      endpoint: (data.proxyEndpoint || endpoint).replace(/\/$/, ""),
      activeModelId: data.activeModel?.id || null,
      device: data.activeModel?.device || data.runtime?.preferredDevice || "NPU",
      fromDesktopApp,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function buildLocalNpuUnifiedModel(state: LocalNpuBridgeState): UnifiedModel {
  const shortModel = state.activeModelId ? state.activeModelId.split("/").pop() : null;
  return {
    id: ACER_NPU_MODEL_ID,
    name: shortModel
      ? `Acer ${state.device} Lokal (${shortModel})`
      : `Acer ${state.device} Lokal`,
    description: "Model AI lokal melalui OpenVINO NPU Proxy di perangkat Anda (tanpa API Key).",
    baseUrl: state.endpoint,
    apiKey: "",
    endpointPath: "/chat/completions",
    headers: [
      { key: "Content-Type", value: "application/json" },
      { key: "X-Maxy-Tool", value: "Maxy Prompt Builder" },
    ],
    customBody: [],
    bodyType: "json-raw",
    jsonRawBody: JSON.stringify(
      {
        model: state.activeModelId || ACER_NPU_MODEL_ID,
        messages: "{{messages}}",
        temperature: 0.7,
        max_tokens: 1024,
      },
      null,
      2
    ),
    systemPrompt: "You are a helpful AI prompt engineering assistant running locally on Intel NPU.",
    responseTextPath: "choices.0.message.content",
    streamEnabled: false,
    streamTextPath: "choices.0.delta.content",
    timeout: 120,
    labels: ["Local", "NPU"],
  };
}

export async function callLocalOpenAiChat(
  endpointUrl: string,
  messages: Array<{ role: string; content: string }>,
  options?: { model?: string; temperature?: number; maxTokens?: number }
): Promise<Response> {
  const cleanUrl = endpointUrl.includes("/chat/completions")
    ? endpointUrl
    : `${endpointUrl.replace(/\/$/, "")}/chat/completions`;

  const res = await fetch(cleanUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Maxy-Tool": "Maxy Prompt Builder",
    },
    body: JSON.stringify({
      model: options?.model || ACER_NPU_MODEL_ID,
      messages,
      temperature: options?.temperature ?? 0.7,
      max_tokens: options?.maxTokens ?? 1024,
    }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg =
      data?.error?.message ||
      data?.error ||
      (res.status === 503
        ? "Belum ada model AI yang dimuat di memori NPU. Muat model terlebih dahulu di Maxy Playground → Model AI Lokal."
        : `HTTP ${res.status}`);
    return new Response(JSON.stringify({ error: String(errMsg) }), {
      status: res.status || 503,
      headers: { "Content-Type": "application/json" },
    });
  }

  const text = String(data?.choices?.[0]?.message?.content || "").trim();
  const tokenUsage = data?.usage
    ? {
        input: Number(data.usage.prompt_tokens || 0),
        output: Number(data.usage.completion_tokens || 0),
      }
    : undefined;

  return new Response(
    JSON.stringify({
      text,
      tokenUsage,
      rawResponse: data,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }
  );
}
