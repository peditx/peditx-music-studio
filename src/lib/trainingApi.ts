/**
 * ACE-Step 1.5 Training, Dataset Builder and Result Analysis API client.
 * All requests route through the Rust proxy (no CORS, loopback only).
 */
import type { ApiConnectionConfig } from '../types/studio';
import { aceRequest } from './tauriBridge';

type Config = Pick<ApiConnectionConfig, 'baseUrl' | 'apiKey'>;

async function call<T = any>(
  config: Config,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const res = await aceRequest(method, path, body, config.baseUrl);
  if (!res.ok) {
    const detail = (res.data as any)?.detail || (res.data as any)?.error || `HTTP ${res.status}`;
    throw new Error(`${method} ${path}: ${detail}`);
  }
  const payload = (res.data as any)?.data ?? res.data;
  return payload as T;
}

// ─── Dataset builder ──────────────────────────────────────────────────────

export const datasetApi = {
  scan: (c: Config, audio_dir: string) => call(c, 'POST', '/v1/dataset/scan', { audio_dir }),
  load: (c: Config, dataset_json_path: string) =>
    call(c, 'POST', '/v1/dataset/load', { dataset_json_path }),
  save: (
    c: Config,
    body: {
      save_path: string;
      dataset_name?: string;
      custom_tag?: string;
      tag_position?: string;
      all_instrumental?: boolean;
      genre_ratio?: number;
    }
  ) => call(c, 'POST', '/v1/dataset/save', body),
  samples: (c: Config, offset = 0, limit = 50) =>
    call(c, 'GET', `/v1/dataset/samples?offset=${offset}&limit=${limit}`),
  sample: (c: Config, idx: number) => call(c, 'GET', `/v1/dataset/sample/${idx}`),
  updateSample: (c: Config, idx: number, body: Record<string, unknown>) =>
    call(c, 'PUT', `/v1/dataset/sample/${idx}`, body),
  autoLabelAsync: (
    c: Config,
    body: {
      dataset_json_path?: string;
      save_path?: string;
      lm_model_path?: string;
      format_lyrics?: boolean;
      transcribe_lyrics?: boolean;
      skip_metas?: boolean;
      only_unlabeled?: boolean;
    }
  ) => call(c, 'POST', '/v1/dataset/auto_label_async', body),
  autoLabelStatus: (c: Config, taskId?: string) =>
    call(
      c,
      'GET',
      taskId ? `/v1/dataset/auto_label_status/${taskId}` : '/v1/dataset/auto_label_status'
    ),
  preprocessAsync: (c: Config, body: { output_dir: string; skip_existing?: boolean }) =>
    call(c, 'POST', '/v1/dataset/preprocess_async', body),
  preprocessStatus: (c: Config, taskId?: string) =>
    call(
      c,
      'GET',
      taskId ? `/v1/dataset/preprocess_status/${taskId}` : '/v1/dataset/preprocess_status'
    ),
};

// ─── Training ─────────────────────────────────────────────────────────────

export interface LoraTrainingConfig {
  tensor_dir: string;
  lora_rank: number;
  lora_alpha: number;
  lora_dropout: number;
  learning_rate: number;
  train_epochs: number;
  train_batch_size: number;
  gradient_accumulation: number;
  save_every_n_epochs: number;
  training_shift: number;
  training_seed: number;
  lora_output_dir: string;
  use_fp8: boolean;
  gradient_checkpointing: boolean;
}

export interface LokrTrainingConfig {
  tensor_dir: string;
  lokr_linear_dim: number;
  lokr_linear_alpha: number;
  lokr_factor: number;
  lokr_decompose_both: boolean;
  lokr_use_tucker: boolean;
  lokr_use_scalar: boolean;
  lokr_weight_decompose: boolean;
  learning_rate: number;
  train_epochs: number;
  train_batch_size: number;
  gradient_accumulation: number;
  save_every_n_epochs: number;
  training_shift: number;
  training_seed: number;
  output_dir: string;
  gradient_checkpointing: boolean;
}

export const trainingApi = {
  startLora: (c: Config, body: LoraTrainingConfig) =>
    call(c, 'POST', '/v1/training/start', body),
  startLokr: (c: Config, body: LokrTrainingConfig) =>
    call(c, 'POST', '/v1/training/start_lokr', body),
  stop: (c: Config) => call(c, 'POST', '/v1/training/stop', {}),
  status: (c: Config) => call<Record<string, any>>(c, 'GET', '/v1/training/status'),
  loadTensorInfo: (c: Config, tensor_dir: string) =>
    call(c, 'POST', '/v1/training/load_tensor_info', { tensor_dir }),
  exportLora: (c: Config, export_path: string, lora_output_dir: string) =>
    call(c, 'POST', '/v1/training/export', { export_path, lora_output_dir }),
};
