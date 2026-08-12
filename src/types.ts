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
}

export const DEFAULT_SETTINGS: SagentSettings = {
  autoApprove: false,
  apiProvider: 'local',
  apiBaseUrl: '',
  apiKey: '',
  apiModel: '',
  lastProjectPath: '',
  notificationsEnabled: true,
  localPort: 1234,
  temperature: 0.3,
  autoDevServer: true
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
}

export const MAX_AUTO_TURNS = 15;
export const CONTEXT_CHAR_BUDGET = 24000;
export const KEEP_RECENT_VERBATIM = 8;
export const MAX_TERMINAL_LINES = 500;

export const ROLE_COLORS: Record<string, string> = {
  architect: '#f59e0b',
  coder: '#3b82f6',
  tester: '#10b981',
};
