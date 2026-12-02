import type { ChatHit } from './text.ts';

export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'plan' | 'bypass';

export interface SagentSettings {
  apiProvider: string;
  apiBaseUrl: string;
  apiKey: string;
  apiModel: string;
  lastProjectPath: string;
  /** Kenar çubuğundaki klasörler (sohbetler bunların altında listelenir). */
  folders?: string[];
  /** Proje başına çalışma alanına eklenen ek klasörler (çok köklü çalışma alanı). */
  workspaceFolders?: Record<string, string[]>;
  notificationsEnabled: boolean;
  localPort?: number;
  temperature?: number;
  /** Araç sonucundan sonraki turlarda (model iş ortasındayken) temperature. */
  toolTemperature?: number;
  /** native: sağlayıcının tool calling'i; json: şemayla kısıtlı tek JSON nesnesi (araç çağrısını beceremeyen yerel modeller). */
  toolFormat?: 'native' | 'json';
  /** compact: kısa sistem talimatı ve temel araçlar (küçük modeller). */
  promptProfile?: 'full' | 'compact';
  reasoningMode?: ReasoningMode;
  /** Token. 0 = otomatik (sağlayıcıda yüklü modelin ayarı). */
  contextLength?: number;
  /** 'auto' = sağlayıcının kendi ayarı. */
  gpuOffload?: 'auto' | 'max' | 'off' | '0.75' | '0.5' | '0.25';
  maxOutputTokens?: number;
  /** Seçili model yüklenirken diğer modelleri boşalt (VRAM'i tek modele ver). */
  unloadOtherModels?: boolean;
  maxAgentTurns?: number;
  /** /goal: hedef en fazla kaç kez denetlenip sürdürülür. */
  goalMaxChecks?: number;
  /** Sohbet başında prompt'a giren repo haritasının token bütçesi; 0 = kapalı. */
  repoMapTokens?: number;
  commandTimeoutSec?: number;
  permissionMode?: PermissionMode;
  /** Ajanın komut kabuğu. 'auto' = Git Bash varsa o, yoksa PowerShell. */
  shell?: 'auto' | 'bash' | 'powershell';
  /** Ajan komutları kum havuzunda (Windows): yalnız çalışma alanı klasörlerine yazabilir; kabuk PowerShell olur. */
  sandbox?: boolean;
  /** Çökmeleri userData/crashes altına kaydet (yerel, gönderilmez; yeniden başlatınca geçerli). */
  crashReports?: boolean;
  /** web_search arka ucu: DuckDuckGo (anahtarsız, hız sınırlı), SearXNG (kendi sunucun) ya da Brave Search API. */
  searchProvider?: 'duckduckgo' | 'searxng' | 'brave';
  /** SearXNG adresi (ör. http://127.0.0.1:8888); JSON biçimi ayarlarında açık olmalı. */
  searchUrl?: string;
  searchKey?: string;
  /** codebase_search için embedding modeli (ör. nomic-embed-text); boş = kapalı. */
  embedModel?: string;
  /** Embedding sunucusu (OpenAI-uyumlu /v1/embeddings); boş = yerel sağlayıcının adresi ya da Ollama. */
  embedUrl?: string;
  /** Onaylanan proje MCP sunucuları: "ad:yapılandırma-hash". */
  mcpApproved?: string[];
  /** Onaylanan proje hook yapılandırmaları (içerik hash'i). */
  hooksApproved?: string[];
  /** Editörde Tab ile kabul edilen satır içi kod önerisi. */
  autocomplete?: boolean;
  /** Tamamlama modeli; boş = sohbet modeli. */
  autocompleteModel?: string;
  /** Görev modelleri (aynı sağlayıcıda); boş: ana model. */
  subagentModel?: string;
  summaryModel?: string;
  commitModel?: string;
  nextEdit?: boolean;
  /** Ctrl+S önce belgeyi biçimlendirir (dil sunucusu ya da Monaco'nun biçimlendiricisi). */
  formatOnSave?: boolean;
  /** Editörde Vim tuşları (monaco-vim); :w kaydeder. */
  vim?: boolean;
  /** Kısayol eylemi → tuş ("Ctrl+Shift+KeyG"); boş dize kısayolu kaldırır, yoksa varsayılan. */
  keybindings?: Record<string, string>;
  /** Model görselleri anlar: tarayıcı ekran görüntüsü ve seçilen öğenin görüntüsü modele gider. */
  vision?: boolean;
  /** Ajan öğrendiklerini ~/.claude/projects/<proje>/memory altına yazar; MEMORY.md her sohbette prompt'a girer. */
  autoMemory?: boolean;
  /** Dil sunucuları: editörde hatalar, ajana düzenleme sonrası tanılar ve `lsp` aracı. */
  lsp?: boolean;
  /** Ek/değiştirilen sunucular, Claude Code .lsp.json biçiminde JSON metni. */
  lspServers?: string;
  /** Düzenlemeden sonra tanılar için en fazla bekleme (saniye). */
  lspWaitSec?: number;
  /** Sohbeti yürüten ajan: '' = Sagent (seçili model); yoksa ACP ajanının kimliği (Claude Code, Codex, Gemini CLI…). */
  chatAgent?: string;
  /** Kullanıcının eklediği ACP ajanları, JSON: { "Ad": { "command": "...", "args": [], "env": {} } }. */
  acpAgents?: string;
  /** Görünüm: 'system' işletim sisteminin açık/koyu seçimini izler. */
  theme?: 'dark' | 'light' | 'system';
  /** Chromium yakınlaştırma düzeyi: ölçek 1.2^zoom (0 = %100); Ctrl+= / Ctrl+- / Ctrl+0. */
  zoom?: number;
}

export interface McpServerStatus {
  name: string;
  scope: 'user' | 'project';
  state: 'connected' | 'failed' | 'pending' | 'disabled' | 'needs-auth';
  error?: string;
  tools: string[];
  /** Komut satırı ya da URL. */
  target: string;
  /** Sadece onay bekleyen proje sunucularında. */
  approvalKey?: string;
  /** Uzak sunucu: kayıtlı OAuth token'ı var mı (Çıkış yap). */
  signedIn?: boolean;
  /** Sunucunun günlük bildirimleri (son 100). */
  logs?: string[];
}

export type ElicitValue = string | number | boolean | string[];

/** MCP elicitation formunun bir alanı (düz şemadan; bkz. electron/agent/elicit.ts). */
export interface ElicitField {
  key: string;
  title: string;
  description?: string;
  required: boolean;
  kind: 'text' | 'number' | 'integer' | 'boolean' | 'select' | 'multi';
  options?: { value: string; label: string }[];
  format?: 'email' | 'uri' | 'date' | 'date-time';
  /** Sayı aralığı, metin uzunluğu ya da seçim adedi. */
  min?: number;
  max?: number;
  default?: ElicitValue;
}

/** Ayarlar ve sohbet için ACP ajanı özeti. */
export interface AcpAgentInfo {
  id: string;
  name: string;
  description?: string;
  version?: string;
}
export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string;
  terminal: boolean;
}

/** MCP sunucusunun kullanıcıya sorusu: form ya da tarayıcıda açılacak adres. */
export type McpElicit = { id: string; server: string; message: string } & ({ fields: ElicitField[] } | { url: string });

export interface PluginInfo {
  /** ad@pazar */
  id: string;
  name: string;
  marketplace: string;
  version: string;
  description: string;
  enabled: boolean;
  summary: { skills: number; commands: number; agents: number; hooks: number; mcp: number; lsp: number } | null;
}
export interface PluginsState {
  marketplaces: { name: string; source: string; error?: string; plugins: { name: string; description: string; category?: string; installed: boolean }[] }[];
  installed: PluginInfo[];
}
export type PluginOp = 'add-marketplace' | 'update-marketplace' | 'remove-marketplace' | 'install' | 'uninstall' | 'enable' | 'disable';

export type ReasoningMode = 'off' | 'low' | 'medium' | 'high';

export const DEFAULT_SETTINGS: SagentSettings = {
  apiProvider: 'local',
  apiBaseUrl: '',
  apiKey: '',
  apiModel: '',
  lastProjectPath: '',
  notificationsEnabled: true,
  localPort: 0,
  temperature: 0.3,
  toolTemperature: undefined, // undefined: ana temperature (Qwen vb. açgözlü örneklemede tekrar döngüsüne girer)
  toolFormat: 'native',
  promptProfile: 'full',
  reasoningMode: 'low',
  contextLength: 0,
  gpuOffload: 'auto',
  maxOutputTokens: 8192,
  unloadOtherModels: true,
  maxAgentTurns: 50,
  goalMaxChecks: 10,
  repoMapTokens: 1024,
  commandTimeoutSec: 120,
  permissionMode: 'default',
  shell: 'auto',
  sandbox: false,
  crashReports: false,
  searchProvider: 'duckduckgo',
  searchUrl: '',
  searchKey: '',
  embedModel: '',
  embedUrl: '',
  mcpApproved: [],
  hooksApproved: [],
  autocomplete: true,
  autocompleteModel: '',
  subagentModel: '',
  summaryModel: '',
  commitModel: '',
  nextEdit: false,
  vision: false,
  autoMemory: true,
  formatOnSave: false,
  vim: false,
  keybindings: {},
  workspaceFolders: {},
  lsp: true,
  lspServers: '',
  lspWaitSec: 10,
  chatAgent: '',
  acpAgents: '',
  theme: 'dark',
  zoom: 0,
};

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface Todo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface EditDiff {
  path: string;
  startLine: number;
  removed: string[];
  added: string[];
}

/** Sadece arayüz için; modele gönderilmez. */
export interface ToolMeta {
  isError?: boolean;
  /** Tek satırlık sonuç özeti ("120 satır", "çıkış kodu 1"). */
  summary?: string;
  diff?: EditDiff;
  todos?: Todo[];
}

export interface Message {
  /** Kullanıcı mesajlarında: geri alma (rewind) noktası. */
  id?: string;
  /** 'system' sadece eski oturumlarda bulunur. */
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  reasoning?: string;
  /** data: URL görseller. */
  images?: string[];
  /** Eski oturum formatı. */
  image?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  /** Araç mesajında aracın adı. */
  name?: string;
  meta?: ToolMeta;
  /** Bağlam özeti: model bu mesajdan öncesini görmez. */
  summary?: boolean;
  /** Eski araç çıktısı bağlamdan düşürüldü (ekranda tamamı kalır). */
  trimmed?: boolean;
  /** @ ile eklenen dosyaların içeriği; modele gider, ekranda gösterilmez. */
  attached?: string;
  /** @ ile eklenen dosya yolları. */
  attachedFiles?: string[];
  /** @ ile eklenen geçmiş sohbetler; içerikleri gönderilirken modele eklenir. */
  attachedChats?: ChatRef[];
  /** Gönderilirken editörde açık olan dosya / seçim. */
  ide?: IdeContext;
  /** Tasarım modu: tarayıcıda seçilen öğe (görüntüsü varsa images'a eklenir). */
  element?: PickedElement;
  /** Bu mesajdan önce "#" ile hafızaya eklenen notlar ("CLAUDE.md: …"); model bu sohbette de uysun. */
  notes?: string[];
  /** Araç sonucu: dokunulan dosyaya ait yola bağlı talimatlar (modele içerikle birlikte gider, kırpılmaz). */
  rules?: { files: string[]; text: string };
  /** Kullanıcı yazmadı: arka plan görevi bitti (task) ya da zamanlanmış istem (schedule). */
  auto?: 'task' | 'schedule';
}

/** Tarayıcıda "Öğe seç" ile tıklanan öğe. */
export interface PickedElement {
  url: string;
  selector: string;
  tag: string;
  text: string;
  /** outerHTML (kırpılmış). */
  html: string;
  styles: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
  /** vision açıksa öğenin ekran görüntüsü (data: URL). */
  image?: string;
}

/** Sohbete giden editör bağlamı: açık dosya ve (varsa) seçili satırlar. */
export interface IdeContext {
  path: string;
  startLine?: number;
  endLine?: number;
  text?: string;
}

export interface PermissionRequest {
  id: string;
  tool: string;
  title: string;
  command?: string;
  diff?: EditDiff;
  /** write_file: dosyanın eski ve yeni tam hali; path farkı boyamak için (dil uzantıdan). */
  path?: string;
  before?: string;
  after?: string;
  plan?: string;
  url?: string;
  /** Doluysa "oturum boyunca izin ver" seçeneği bu açıklamayla gösterilir. */
  alwaysLabel?: string;
  /** ask_user: ajanın kullanıcıya seçenekli soruları. */
  questions?: UserQuestion[];
  /** Arka plan alt ajanının isteği ("ad: açıklama"); ana çalışma bitse de kart kalır. */
  task?: string;
  /** Otomatik mod bu isteği riskli buldu: nedeni. */
  why?: string;
}

export interface UserQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export interface PermissionDecision {
  allow: boolean;
  always?: boolean;
  feedback?: string;
  /** Plan onayında geçilecek mod. */
  mode?: PermissionMode;
  /** ask_user: soru başına cevap (çoklu seçim ", " ile birleşik). */
  answers?: string[];
}

export type AgentEvent =
  | { type: 'messages'; messages: Message[] }
  | { type: 'turn_start' }
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'status'; text: string }
  | { type: 'permission'; request: PermissionRequest }
  | { type: 'usage'; promptTokens?: number; cachedTokens?: number; contextTokens: number; ttftMs: number; outputTokens?: number; tps?: number }
  /** Model isteği sürerken: prefill = istem işleniyor (tahmini istem token'ı), gen = üretilen token (tahmin) ve hız. */
  | {
      type: 'progress';
      phase: 'prefill' | 'gen';
      tokens: number;
      tps?: number;
      /** prefill: işlenen yüzde; est = önceki isteklerin hızından tahmin. */ pct?: number;
      est?: boolean;
    }
  /** Çalışan bash çağrısının yeni çıktısı (arayüzde son satırlar canlı görünür). */
  | { type: 'tool_output'; id: string; text: string }
  /** /btw yanıtının şu ana kadarki metni. */
  | { type: 'btw'; text: string }
  | { type: 'error'; message: string }
  | { type: 'info'; message: string }
  /** /goal denetimi geçti. */
  | { type: 'goal_met' }
  | { type: 'mode'; mode: PermissionMode }
  /** Ajan boştayken sohbeti başlatır (arka plan görevi bitti, zamanlanmış istem); çalışıyorsa bitince. */
  | { type: 'wake'; message: Message; root: string; project: string }
  /** Onay isteği iptal edildi (görev durdu): kart kalkar. */
  | { type: 'ask_cancel'; id: string };

/** /goal: ajan durmak istediğinde denetlenen bitiş ölçütü. */
export interface Goal {
  text: string;
  /** Çıkış kodu 0 olunca hedef sağlanmış sayılır; yoksa model konuşmaya bakıp yargılar. */
  check?: string;
}

/** Sohbetin ayrı çalışma kopyası: git worktree, sagent/<ad> dalı. */
export interface Worktree {
  path: string;
  branch: string;
  project: string;
}

/** Test gezgini: kaynaktan bulunan test ve gruplar (children olan grup: describe ya da Test sınıfı). */
export type TestRunner = 'node' | 'pytest' | 'vitest' | 'jest';
export interface TestItem {
  name: string;
  line: number;
  children?: TestItem[];
}
/** cwd: JS'de en yakın package.json klasörü (vitest/jest orada çalışır). */
export interface TestFile {
  path: string;
  rel: string;
  root: string;
  cwd: string;
  runner: TestRunner;
  items: TestItem[];
}
/** path: grup adları + test adı. */
export interface TestResult {
  file: string;
  path: string[];
  status: 'pass' | 'fail' | 'skip';
  message?: string;
  ms: number;
}

/** .vscode/launch.json'daki node yapılandırmasının desteklenen alanları. */
export interface DebugConfig {
  name: string;
  request: 'launch' | 'attach';
  program?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  runtimeExecutable?: string;
  runtimeArgs?: string[];
  address?: string;
  port?: number;
  stopOnEntry?: boolean;
  /** launch.json "type": node | python | debugpy | go | lldb | lldb-dap | cppdbg | gdb; yoksa dosya uzantısından. */
  type?: string;
  /** DAP adaptörü (PATH'teki varsayılan yerine) ve argümanları */
  debugAdapterPath?: string;
  debugAdapterArgs?: string[];
  /** Python yorumlayıcısı (debugpy bununla çalışır) */
  python?: string;
  justMyCode?: boolean;
  /** Go: auto | debug | test | exec */
  mode?: string;
}
/** ref: açılabilen nesnenin kimliği (Runtime.getProperties ile çocukları gelir). */
export interface DebugVar {
  name: string;
  value: string;
  ref?: string;
}
export interface DebugFrame {
  id: string;
  name: string;
  file: string | null;
  line: number;
  column: number;
  scopes: DebugVar[];
}
export type DebugEvent =
  | { type: 'paused'; reason: string; frames: DebugFrame[] }
  | { type: 'resumed' }
  | { type: 'output'; text: string; category: 'stdout' | 'stderr' | 'console' }
  | { type: 'terminated'; code?: number | null };

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  totalTokens: number;
  /** Sohbetin çalıştığı proje klasörü (kenar çubuğunda bu klasörün altında). Eski oturumlarda yok. */
  project?: string;
}

export interface ChatRef {
  id: string;
  title: string;
}
/** Kullanıcı mesajı başına ajanın değiştirdiği dosyalar (kronolojik). */
export interface Checkpoint {
  messageId: string;
  files: string[];
}

/** Sohbet geçmişinde arama sonucu: oturum başına ilk birkaç eşleşme. */
export interface SessionHit {
  id: string;
  title: string;
  updatedAt: string;
  hits: ChatHit[];
  /** Eşleşen mesaj sayısı. */
  count: number;
}

export interface FileItem {
  name: string;
  isDirectory: boolean;
}

export interface ConnectionStatus {
  connected: boolean;
  model?: string;
}
