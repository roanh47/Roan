/** Field shapes for the generation panel: status reply and the rows it renders. */

export interface GenerateStatus {
  backend: string;
  imageBackend: string;
  videoBackend: string;
  musicBackend: string;
  baseUrl: string;
  model: string;
  timeoutMs: number | null;
  pollIntervalMs: number | null;
  maxBytes: number | null;
  workflowSet: boolean;
  apiKeySet: boolean;
  problem: string | null;
}

export interface GenerateAnswer {
  ok?: boolean;
  error?: string;
  generate?: GenerateStatus;
}

export const TEXT_FIELDS = [
  ["imageBackend", "Image provider", "comfyui or openai-images; empty picks automatically"],
  ["videoBackend", "Video provider", "empty picks automatically"],
  ["musicBackend", "Music provider", "empty picks automatically"],
  ["backend", "Provider for every kind", "optional pin; the per-kind fields win"],
  ["baseUrl", "Provider address", "http://127.0.0.1:8188 for ComfyUI"],
  ["model", "Model", "gpt-image-1 for OpenAI images"],
] as const;

export const NUMBER_FIELDS = [
  ["timeoutMs", "Timeout (ms)"],
  ["pollIntervalMs", "ComfyUI poll interval (ms)"],
  ["maxBytes", "Largest download (bytes)"],
] as const;

export type TextField = (typeof TEXT_FIELDS)[number][0];
export type NumberField = (typeof NUMBER_FIELDS)[number][0];
