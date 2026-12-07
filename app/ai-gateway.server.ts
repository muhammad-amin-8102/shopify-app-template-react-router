const GEMINI_MODEL_PATTERN = /^gemini-/i;

export type GeminiModel = {
  id: string;
  enabled: boolean;
  unavailableReason?: string;
};

export type GatewayModel = GeminiModel & {
  ownedBy?: string;
};

export class AIGatewayConfigError extends Error {
  constructor() {
    super("Neon AI Gateway environment variables are not configured.");
    this.name = "AIGatewayConfigError";
  }
}

export class AIGatewayRequestError extends Error {
  public readonly status: number;

  constructor(
    status: number,
    message: string,
  ) {
    super(message);
    this.name = "AIGatewayRequestError";
    this.status = status;
  }
}

export class AIGatewayProtocolError extends Error {
  constructor() {
    super("Neon AI Gateway returned an unsupported response.");
    this.name = "AIGatewayProtocolError";
  }
}

type GatewayUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
};

function gatewayConfig() {
  const baseUrl = process.env.NEON_AI_GATEWAY_BASE_URL;
  const token = process.env.NEON_AI_GATEWAY_TOKEN;

  if (!baseUrl || !token) {
    throw new AIGatewayConfigError();
  }

  return { baseUrl: baseUrl.replace(/\/+$/, ""), token };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function requestJson(
  path: string,
  init?: RequestInit,
): Promise<{ response: Response; payload: unknown }> {
  const { baseUrl, token } = gatewayConfig();
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(45_000),
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AIGatewayProtocolError();
  }

  return { response, payload };
}

export async function listGatewayModels(): Promise<GatewayModel[]> {
  const { response, payload } = await requestJson("/v1/models");
  if (!response.ok) {
    throw new AIGatewayRequestError(
      response.status,
      "Could not load models from Neon AI Gateway.",
    );
  }
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new AIGatewayProtocolError();
  }

  return payload.data.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string") return [];
    return [{
      id: entry.id,
      enabled: entry.enabled === true,
      ...(typeof entry.owned_by === "string"
        ? { ownedBy: entry.owned_by }
        : {}),
      ...(typeof entry.unavailable_reason === "string"
        ? { unavailableReason: entry.unavailable_reason }
        : {}),
    }];
  });
}

export async function listGeminiModels(): Promise<GeminiModel[]> {
  return (await listGatewayModels())
    .filter(
      (model) =>
        GEMINI_MODEL_PATTERN.test(model.id) || model.ownedBy === "google",
    )
    .map(({ id, enabled, unavailableReason }) => ({
      id,
      enabled,
      ...(unavailableReason ? { unavailableReason } : {}),
    }));
}

export async function generateChatCompletion({
  model,
  systemPrompt,
  userPrompt,
  temperature,
  maxOutputTokens,
  retryCount,
}: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxOutputTokens: number;
  retryCount: number;
}): Promise<{ content: string; usage: GatewayUsage }> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    max_tokens: maxOutputTokens,
  };
  if (model !== "gemini-4-argon") {
    body.temperature = temperature;
  }

  let response: Response | undefined;
  let payload: unknown;
  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    ({ response, payload } = await requestJson("/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));

    if (
      response.ok ||
      ![429, 500, 502, 503, 504].includes(response.status) ||
      attempt === retryCount
    ) {
      break;
    }

    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(500 * 2 ** attempt, 4000)),
    );
  }

  if (!response?.ok) {
    throw new AIGatewayRequestError(
      response?.status ?? 502,
      "Neon AI Gateway could not complete the generation request.",
    );
  }
  if (!isRecord(payload) || !Array.isArray(payload.choices)) {
    throw new AIGatewayProtocolError();
  }

  const firstChoice = payload.choices[0];
  if (
    !isRecord(firstChoice) ||
    !isRecord(firstChoice.message) ||
    typeof firstChoice.message.content !== "string"
  ) {
    throw new AIGatewayProtocolError();
  }

  const rawUsage = isRecord(payload.usage) ? payload.usage : {};
  const tokenCount = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;

  return {
    content: firstChoice.message.content,
    usage: {
      promptTokens: tokenCount(rawUsage.prompt_tokens),
      completionTokens: tokenCount(rawUsage.completion_tokens),
      totalTokens: tokenCount(rawUsage.total_tokens),
    },
  };
}
