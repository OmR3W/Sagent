export interface SagentSettings {
  autoApprove: boolean;
  apiProvider: string;
  apiBaseUrl: string;
  apiKey: string;
  apiModel: string;
  lastProjectPath: string;
  notificationsEnabled: boolean;
  localPort?: number;
  temperature?: number;
  autoDevServer?: boolean;
  autoGitCommit?: boolean;
  useNativeTools?: boolean;
  reasoningMode?: ReasoningMode;
  /** Token. 0 = otomatik (LM Studio'da yüklü modelin ayarı). */
  contextLength?: number;
  /** 'auto' = LM Studio'nun kendi ayarı. */
  gpuOffload?: 'auto' | 'max' | 'off' | '0.75' | '0.5' | '0.25';
  maxOutputTokens?: number;
  /** Seçili model yüklenirken LM Studio'daki diğer LLM'leri boşalt (VRAM'i tek modele ver). */
  unloadOtherModels?: boolean;
  maxAgentTurns?: number;
  commandTimeoutSec?: number;
}

export type ReasoningMode = 'off' | 'low' | 'medium' | 'high';

export const DEFAULT_SETTINGS: SagentSettings = {
  autoApprove: false,
  apiProvider: 'local',
  apiBaseUrl: '',
  apiKey: '',
  apiModel: '',
  lastProjectPath: '',
  notificationsEnabled: true,
  localPort: 0,
  temperature: 0.3,
  autoDevServer: true,
  autoGitCommit: false,
  useNativeTools: false,
  reasoningMode: 'low',
  contextLength: 0,
  gpuOffload: 'auto',
  maxOutputTokens: 8192,
  unloadOtherModels: true,
  maxAgentTurns: 15,
  commandTimeoutSec: 45,
};

export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoning?: string;
  image?: string;
  agentRole?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  totalTokens: number;
}

export interface FileItem {
  name: string;
  isDirectory: boolean;
}

export interface ConnectionStatus {
  connected: boolean;
  model?: string;
}

export interface ToolMatch {
  type: string;
  params: Record<string, string>;
  raw: string;
  index: number;
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
  finishReason?: string | null;
  toolCallDeltas?: any[];
}

export interface PendingApproval {
  id: string;
  kind: 'write' | 'delete' | 'append' | 'command';
  file?: string;
  command?: string;
  before?: string;
  after?: string;
  toolType: string;
  autoCount?: number;
  /** Onaylanınca çalışır; dönen metin modele geri bildirilir. */
  execute: () => Promise<string>;
}

export const KEEP_RECENT_VERBATIM = 8;
export const MAX_TERMINAL_LINES = 500;

export const ROLE_COLORS: Record<string, string> = {
  architect: '#f59e0b',
  coder: '#3b82f6',
  tester: '#10b981',
};
