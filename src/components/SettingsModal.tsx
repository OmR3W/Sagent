import React, { useState, useEffect } from 'react';
import type { PermissionMode, SagentSettings } from '../types';
import { MODES } from '../hooks/useChat';
import { McpSettings } from './McpSettings';
import { AgentSettings } from './AgentSettings';
import { PluginSettings } from './PluginSettings';
import { PermissionSettings } from './PermissionSettings';
import { SubagentSettings } from './SubagentSettings';
import { zoomPercent, zoomStep } from '../theme';
import { lang, langSetting, setLang, t } from '../i18n';
import { resetTabStats, tabStats, type TabStat } from '../tabStats';

interface SettingsModalProps {
  settings: SagentSettings;
  onUpdate: <K extends keyof SagentSettings>(key: K, value: SagentSettings[K]) => void;
  onClose: () => void;
  root: string | null;
  /** Açılınca kaydırılacak bölümün id'si (örn. /permissions). */
  section?: string;
  /** Ajan girişi gibi terminalde çalışacak komut. */
  onRunInTerminal: (command: string) => void;
  /** Alt ajan dosyasını editörde aç (ayarlar kapanır). */
  onOpenFile: (path: string) => void;
}

/** Tab önerisi ölçümü: istek, ortalama gecikme, kabul oranı (bu bilgisayarda biriken). */
const TabStatsLine: React.FC = () => {
  const [s, setS] = useState(tabStats);
  const part = (label: string, x: TabStat) =>
    x.requests
      ? t(
          '{0}: {1} istek, ort. {2} ms, {3} gösterildi, %{4} kabul',
          label,
          x.requests,
          Math.round(x.ms / x.requests),
          x.shown,
          x.shown ? Math.round((100 * x.accepted) / x.shown) : 0,
        )
      : t('{0}: henüz yok', label);
  return (
    <span className="settings-hint">
      {part(t('Tab tamamlama'), s.fim)} · {part(t('Sonraki düzenleme'), s.nes)}{' '}
      <button
        className="b ghost"
        disabled={!s.fim.requests && !s.nes.requests}
        onClick={() => {
          resetTabStats();
          setS(tabStats());
        }}
      >
        {t('Sıfırla')}
      </button>
    </span>
  );
};

const LSP_EXAMPLE = `{
  "lua": { "command": "lua-language-server", "extensionToLanguage": { ".lua": "lua" } },
  "clangd": { "disabled": true }
}`;

interface LspStatus {
  error?: string;
  servers: { name: string; command: string; found: boolean; install?: string; error?: string }[];
}

/** Ayarlar → LSP: aç/kapa, PATH'te bulunan sunucular ve ek yapılandırma (Claude Code .lsp.json biçimi). */
const LspSettings: React.FC<Pick<SettingsModalProps, 'settings' | 'onUpdate'>> = ({ settings, onUpdate }) => {
  const [status, setStatus] = useState<LspStatus | null>(null);
  const [config, setConfig] = useState(settings.lspServers ?? '');
  useEffect(() => {
    window.sagentAPI.lspStatus().then(setStatus);
  }, [settings.lspServers]);
  return (
    <>
      <div className="settings-checkbox-group">
        <label>
          <input type="checkbox" checked={settings.lsp ?? true} onChange={e => onUpdate('lsp', e.target.checked)} />
          {t('Dil sunucularını kullan (editörde hatalar; ajan düzenlediği dosyanın hatalarını görür ve kodda gezinir)')}
        </label>
      </div>
      {status?.servers.map(s => (
        <div key={s.name} className="lsp-row">
          <div className="mcp-head">
            <span className={`tool-dot tool-dot--${s.error ? 'error' : s.found ? 'ok' : 'running'}`}>{s.found ? '●' : '○'}</span>
            <strong>{s.name}</strong>
            <code className="mcp-state">{s.command}</code>
            <span className="mcp-state">{s.error ? t('başlatılamadı') : s.found ? t('kurulu') : s.install ? t('yok — {0}', s.install) : t("PATH'te yok")}</span>
          </div>
          {s.error && <pre className="mcp-error">{s.error}</pre>}
        </div>
      ))}
      <span className="settings-hint">{t('Aynı dosya türüne birden çok sunucu varsa sırayla denenir; ilk çalışan kullanılır.')}</span>
      <div className="settings-group" style={{ marginTop: 12 }}>
        <label>{t('Ek sunucular (JSON)')}</label>
        <textarea
          className="settings-input mcp-config"
          value={config}
          onChange={e => setConfig(e.target.value)}
          onBlur={() => {
            if (config !== (settings.lspServers ?? '')) onUpdate('lspServers', config);
          }}
          placeholder={LSP_EXAMPLE}
          spellCheck={false}
        />
        {status?.error && <span className="settings-hint mcp-error">{status.error}</span>}
        <span className="settings-hint">
          {t(
            'Claude Code\'un .lsp.json biçimi; aynı ad varsayılanı ezer, "disabled": true kapatır. Kurulum PATH\'e yeni bir klasör eklediyse uygulamayı yeniden başlat.',
          )}
        </span>
      </div>
    </>
  );
};

const ROLE_MODELS = [
  ['subagentModel', t('Alt ajan modeli'), t('agent aracıyla açılan alt ajanlar (Explore vb.). Ajan dosyasında model: yazıyorsa o geçerli.')],
  ['summaryModel', t('Özet modeli'), t('Bağlam dolunca ve /compact ile konuşmayı özetler. Hazırlanamazsa ana model özetler.')],
  ['commitModel', t('Commit mesajı modeli'), t('Git panelindeki ✨ (mesajı model yazsın) düğmesi.')],
] as const;

/** Sol menü. settings- ile başlayanlar /permissions, /mcp, /agents, /plugin komutlarıyla doğrudan açılır. */
export const SETTINGS_TABS = [
  ['model', 'Model'],
  ['roles', t('Görev modelleri')],
  ['agent', t('Ajan')],
  ['editor', t('Editör')],
  ['look', t('Görünüm')],
  ['lsp', t('Dil sunucuları')],
  ['settings-permissions', t('İzin kuralları')],
  ['settings-subagents', t('Alt ajanlar')],
  ['settings-agents', t('Dış ajanlar (ACP)')],
  ['settings-mcp', t('MCP sunucuları')],
  ['settings-plugins', t("Plugin'ler")],
] as const;
/** Bu sıradan sonrası uzantılar; menüde çizgiyle ayrılır. */
const EXTENSIONS = 6;

/** Yerel sunucular: port ayarı ve model listesi (/v1/models) olanlar, API anahtarı istemeyenler. */
const LOCAL_SERVERS = ['local', 'ollama', 'llamacpp'];
const DEFAULT_PORT: Record<string, number> = { local: 1234, ollama: 11434, llamacpp: 8080 };

// ponytail: elle tutulan liste (yaklaşık indirme boyutu GB); Ollama kütüphanesi değiştikçe güncellenmeli.
const PULL_SUGGESTIONS: [string, number][] = [
  ['nomic-embed-text', 0.3],
  ['qwen2.5-coder:7b', 4.7],
  ['llama3.1:8b', 4.9],
  ['qwen3:8b', 5.2],
  ['qwen2.5-coder:14b', 9],
  ['qwen3:14b', 9.3],
  ['gpt-oss:20b', 14],
  ['devstral:24b', 14],
  ['qwen3:30b', 19],
  ['qwen2.5-coder:32b', 20],
];

/** Ollama'ya uygulama içinden model indirir; belleğe (VRAM, yoksa RAM) sığan önerileri işaretler. */
const OllamaPull: React.FC<{ onDone: (name: string) => void }> = ({ onDone }) => {
  const [name, setName] = useState('');
  const [mem, setMem] = useState<{ vram: number; ram: number } | null>(null);
  const [prog, setProg] = useState<{ status: string; total?: number; completed?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    window.sagentAPI
      .modelMemory()
      .then(setMem)
      .catch(() => {});
  }, []);
  useEffect(() => window.sagentAPI.onOllamaPull(setProg), []);
  const budget = mem ? mem.vram || mem.ram : 0;
  const fits = (gb: number) => budget > 0 && gb + 1.5 <= budget;
  const start = async () => {
    setBusy(true);
    setErr('');
    setProg(null);
    const r = await window.sagentAPI.ollamaPull(name);
    setBusy(false);
    if (r.error) setErr(r.error);
    else {
      setProg({ status: t('İndirildi') });
      onDone(name.trim());
    }
  };
  return (
    <div className="settings-group">
      <label>{t('Model indir')}</label>
      <div className="settings-stack">
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            list="pullList"
            className="settings-input"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder={t('ör. qwen2.5-coder:7b')}
            disabled={busy}
          />
          {busy ? (
            <button className="b ghost" onClick={() => window.sagentAPI.ollamaPullStop()}>
              {t('Durdur')}
            </button>
          ) : (
            <button className="b" disabled={!name.trim()} onClick={start}>
              {t('İndir')}
            </button>
          )}
        </div>
        {prog?.total ? <progress max={prog.total} value={prog.completed ?? 0} style={{ width: '100%' }} /> : null}
        {prog && (
          <span className="settings-hint">
            {prog.status}
            {prog.total ? ` · ${((prog.completed ?? 0) / 1e9).toFixed(1)} / ${(prog.total / 1e9).toFixed(1)} GB` : ''}
          </span>
        )}
        {err && (
          <span className="settings-hint" style={{ color: 'var(--danger, #e5534b)' }}>
            {err}
          </span>
        )}
      </div>
      <datalist id="pullList">
        {PULL_SUGGESTIONS.map(([m, gb]) => (
          <option key={m} value={m}>{`~${gb} GB${fits(gb) ? t(' · sığar') : budget ? t(' · büyük') : ''}`}</option>
        ))}
      </datalist>
      {mem && (
        <span className="settings-hint">
          {mem.vram ? t('Ekran kartı belleği {0} GB', mem.vram.toFixed(0)) : t('NVIDIA ekran kartı bulunamadı; sistem belleği {0} GB', mem.ram.toFixed(0))}{' '}
          {t('— "sığar" işaretliler bu belleğe tam yüklenir.')}
        </span>
      )}
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({ settings, onUpdate, onClose, root, section, onRunInTerminal, onOpenFile }) => {
  const [localModels, setLocalModels] = useState<{ id: string }[]>([]);
  const [modelMaxCtx, setModelMaxCtx] = useState(0);
  const isLocal = settings.apiProvider === 'local' || settings.apiProvider === 'ollama';

  useEffect(() => {
    if (LOCAL_SERVERS.includes(settings.apiProvider)) {
      window.sagentAPI
        .getLocalModels()
        .then((m: any) => {
          if (m) setLocalModels(m);
        })
        .catch(console.error);
    }
  }, [settings.apiProvider]);

  // Ayarlar her açılışta yeniden kurulur; /mcp gibi bir komutla açıldıysa o bölüm seçili gelir.
  const [tab, setTab] = useState<string>(section ?? 'model');

  useEffect(() => {
    window.sagentAPI
      .getModelMaxContext(settings.apiModel)
      .then(setModelMaxCtx)
      .catch(() => setModelMaxCtx(0));
  }, [settings.apiProvider, settings.apiModel]);

  const numberInput = (
    key: 'maxOutputTokens' | 'maxAgentTurns' | 'goalMaxChecks' | 'commandTimeoutSec' | 'lspWaitSec' | 'repoMapTokens',
    fallback: number,
    min: number,
  ) => (
    <input
      type="number"
      min={min}
      className="settings-input"
      value={settings[key] ?? fallback}
      onChange={e => {
        const n = parseInt(e.target.value);
        onUpdate(key, Math.max(min, Number.isNaN(n) ? fallback : n));
      }}
    />
  );

  return (
    <div className="settings-overlay">
      <div className="settings-modal settings-window">
        <nav className="settings-nav">
          <h3>{t('Ayarlar')}</h3>
          {SETTINGS_TABS.map(([id, label], i) => (
            <React.Fragment key={id}>
              {i === EXTENSIONS && <hr />}
              <button aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
                {label}
              </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="settings-main">
          <div className="settings-header">
            <h3>{SETTINGS_TABS.find(([id]) => id === tab)?.[1]}</h3>
            <button onClick={onClose} className="settings-close-btn" aria-label={t('Kapat')}>
              ✕
            </button>
          </div>
          <div className="settings-body">
            {tab === 'model' && (
              <>
                <div className="settings-rows">
                  <div className="settings-group">
                    <label>{t('Sağlayıcı (Provider)')}</label>
                    <select
                      className="settings-input"
                      value={settings.apiProvider}
                      onChange={e => {
                        // eski sağlayıcının varsayılan portu yeni sağlayıcıya taşınmasın (Ollama'nın 11434'ü llama.cpp'ye gitmesin)
                        if (settings.localPort && Object.values(DEFAULT_PORT).includes(settings.localPort)) onUpdate('localPort', 0);
                        onUpdate('apiProvider', e.target.value as any);
                      }}
                    >
                      <option value="local">{t('Yerel LM Studio (localhost:1234)')}</option>
                      <option value="ollama">{t('Ollama (localhost:11434)')}</option>
                      <option value="llamacpp">{t('llama.cpp sunucusu (localhost:8080)')}</option>
                      <option value="openai">{t('OpenAI (ChatGPT)')}</option>
                      <option value="gemini">{t('Google Gemini')}</option>
                      <option value="anthropic">{t('Anthropic (Claude)')}</option>
                      <option value="custom_openai">{t('Özel (OpenAI Uyumlu - Örn: Groq, DeepSeek)')}</option>
                    </select>
                  </div>

                  {LOCAL_SERVERS.includes(settings.apiProvider) && (
                    <div className="settings-group">
                      <label>
                        {t('Yerel Port (boş = varsayılan')} {DEFAULT_PORT[settings.apiProvider]})
                      </label>
                      <input
                        type="number"
                        className="settings-input"
                        value={settings.localPort || ''}
                        placeholder={String(DEFAULT_PORT[settings.apiProvider])}
                        onChange={e => onUpdate('localPort', parseInt(e.target.value) || 0)}
                      />
                    </div>
                  )}

                  {settings.apiProvider === 'custom_openai' && (
                    <div className="settings-group">
                      <label>{t('API Base URL')}</label>
                      <input
                        type="text"
                        className="settings-input"
                        value={settings.apiBaseUrl}
                        onChange={e => onUpdate('apiBaseUrl', e.target.value)}
                        placeholder={t('https://api.groq.com/openai/v1/chat/completions')}
                      />
                    </div>
                  )}

                  {!LOCAL_SERVERS.includes(settings.apiProvider) && (
                    <div className="settings-group">
                      <label>{t('API Key')}</label>
                      <input
                        type="password"
                        className="settings-input"
                        value={settings.apiKey}
                        onChange={e => onUpdate('apiKey', e.target.value)}
                        placeholder={t('sk-...')}
                      />
                    </div>
                  )}

                  <div className="settings-group">
                    <label>{t('Model')}</label>
                    <input
                      list="modelList"
                      className="settings-input"
                      value={settings.apiModel}
                      onChange={e => onUpdate('apiModel', e.target.value)}
                      placeholder={t('Model adı yazın veya listeden seçin...')}
                    />
                  </div>
                  {settings.apiProvider === 'ollama' && (
                    <OllamaPull
                      onDone={name => {
                        window.sagentAPI
                          .getLocalModels()
                          .then((m: any) => m && setLocalModels(m))
                          .catch(console.error);
                        if (!settings.apiModel) onUpdate('apiModel', name);
                      }}
                    />
                  )}
                </div>
                <h4 className="settings-section-title">{t('Donanım')}</h4>
                <div className="settings-rows">
                  {settings.apiProvider === 'llamacpp' ? (
                    <span className="settings-hint">
                      {t("Context ve GPU katmanları llama-server başlatılırken verilir (-c, -ngl); Sagent context'i sunucudan okur.")}
                    </span>
                  ) : (
                    <div className="settings-group">
                      <label>{t('Context uzunluğu (token)')}</label>
                      <select
                        className="settings-input"
                        value={settings.contextLength ?? 0}
                        onChange={e => onUpdate('contextLength', parseInt(e.target.value))}
                      >
                        <option value={0}>
                          {settings.apiProvider === 'local'
                            ? t("Otomatik — LM Studio'da yüklü ayarı kullan")
                            : settings.apiProvider === 'ollama'
                              ? t("Otomatik — Ollama'nın varsayılanı (çoğu zaman ajan için az)")
                              : t('Otomatik — sağlayıcının sınırı')}
                        </option>
                        {[4096, 8192, 16384, 32768, 65536, 131072].map(n => (
                          <option key={n} value={n} disabled={modelMaxCtx > 0 && n > modelMaxCtx}>
                            {n / 1024}
                            {t('K')}
                          </option>
                        ))}
                      </select>
                      <span className="settings-hint">
                        {t('Büyük context daha çok VRAM/RAM ister. Model belleğe sığmazsa yükleme başarısız olur ya da yavaşlar; küçült.')}
                        {modelMaxCtx > 0 && t(' Bu modelin desteklediği en fazla: {0}K.', Math.round(modelMaxCtx / 1024))}
                        {isLocal && t(' Değişiklik bir sonraki mesajda modeli yeniden yükler.')}
                      </span>
                    </div>
                  )}

                  {isLocal && (
                    <>
                      <div className="settings-group">
                        <label>{t('GPU offload')}</label>
                        <select
                          className="settings-input"
                          value={settings.gpuOffload ?? 'auto'}
                          onChange={e => onUpdate('gpuOffload', e.target.value as SagentSettings['gpuOffload'])}
                        >
                          <option value="auto">{settings.apiProvider === 'ollama' ? t("Ollama'nın ayarı") : t("LM Studio'nun ayarı")}</option>
                          <option value="max">{t("Tamamı GPU'da (en hızlı, en çok VRAM)")}</option>
                          <option value="0.75">{t('%75 GPU')}</option>
                          <option value="0.5">{t('%50 GPU')}</option>
                          <option value="0.25">{t('%25 GPU')}</option>
                          <option value="off">{t('Kapalı — sadece CPU/RAM')}</option>
                        </select>
                        <span className="settings-hint">{t("Model VRAM'e sığmıyorsa oranı düşür; kalan katmanlar RAM'de çalışır (daha yavaş).")}</span>
                      </div>

                      <div className="settings-checkbox-group">
                        <label>
                          <input type="checkbox" checked={settings.unloadOtherModels ?? true} onChange={e => onUpdate('unloadOtherModels', e.target.checked)} />
                          {t("Model yüklerken diğer yüklü modelleri boşalt (VRAM'i tek modele ver)")}
                        </label>
                      </div>
                    </>
                  )}

                  <div className="settings-group">
                    <label>{t('Maks. yanıt uzunluğu (token)')}</label>
                    {numberInput('maxOutputTokens', 8192, 256)}
                    {LOCAL_SERVERS.includes(settings.apiProvider) && (
                      <span className="settings-hint">{t("Context'in yarısını geçemez; geçerse otomatik kırpılır.")}</span>
                    )}
                  </div>
                </div>
              </>
            )}
            {tab === 'roles' && (
              <>
                <div className="settings-rows">
                  {ROLE_MODELS.map(([key, label, hint]) => (
                    <div className="settings-group" key={key}>
                      <label>{label}</label>
                      <input
                        list="modelList"
                        className="settings-input"
                        value={settings[key] ?? ''}
                        onChange={e => onUpdate(key, e.target.value)}
                        placeholder={t('Boş: ana model')}
                      />
                      <span className="settings-hint">{hint}</span>
                    </div>
                  ))}
                </div>
                <span className="settings-hint">
                  {t("Aynı sağlayıcıdan daha küçük/hızlı bir model seçersen bu işler hızlanır ve ana modelin context'i korunur.")}
                  {isLocal && t(' Yerelde görev modeli ana modelin yanına yüklenir (ek VRAM/RAM gerekir); "diğer modelleri boşalt" onu boşaltmaz.')}
                </span>
              </>
            )}
            {tab === 'agent' && (
              <>
                <div className="settings-rows">
                  <div className="settings-group">
                    <label>{t('İzin modu')}</label>
                    <select
                      className="settings-input"
                      value={settings.permissionMode ?? 'default'}
                      onChange={e => onUpdate('permissionMode', e.target.value as PermissionMode)}
                    >
                      {MODES.map(m => (
                        <option key={m.value} value={m.value}>
                          {m.label} — {m.hint}
                        </option>
                      ))}
                    </select>
                    <span className="settings-hint">
                      {t(
                        '"Tümüne izin ver": dosya düzenleme, komut, web, MCP ve skill komutları onaysız çalışır (plan modunda plan onayı yine sorulur). Sohbette Shift+Tab ile de değişir.',
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Tek görevde en fazla otomatik tur')}</label>
                    {numberInput('maxAgentTurns', 50, 1)}
                    <span className="settings-hint">{t('Model bu kadar araç turu sonunda durur ve özet verir; kaldığı yerden "devam" diyebilirsin.')}</span>
                  </div>

                  <div className="settings-group">
                    <label>{t('/goal: hedef en fazla kaç kez denetlensin')}</label>
                    {numberInput('goalMaxChecks', 10, 1)}
                    <span className="settings-hint">
                      {t(
                        'Ajan durmak istediğinde hedef denetlenir (verilen komut ya da model); sağlanmadıysa gerekçesiyle devam eder, tur sayacı her denetimde sıfırlanır. Bu kadar denetimden sonra durur.',
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Repo haritası (token)')}</label>
                    {numberInput('repoMapTokens', 1024, 0)}
                    <span className="settings-hint">
                      {t(
                        "Sohbet başında dosyalar ve en çok kullanılan tanımları (fonksiyon, sınıf…) prompt'a eklenir; model projeyi daha az aramayla tanır. Bağlamın en fazla %5'i kullanılır. 0 = kapalı.",
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Komut zaman aşımı (saniye)')}</label>
                    {numberInput('commandTimeoutSec', 120, 5)}
                    <span className="settings-hint">
                      {t(
                        'Uzun süren komutlar (build, test) bu süreden sonra durdurulur. Sunucu gibi bitmeyen komutları ajan arka planda (run_in_background) başlatır.',
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Temperature')}</label>
                    <div className="settings-range">
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.1"
                        className="settings-slider"
                        value={settings.temperature ?? 0.3}
                        onChange={e => onUpdate('temperature', parseFloat(e.target.value))}
                      />
                      <span className="settings-slider-val">{settings.temperature ?? 0.3}</span>
                    </div>
                    <span className="settings-hint">{t('Yaratıcılık; kod için önerilen 0.3.')}</span>
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input
                        type="checkbox"
                        checked={settings.toolTemperature !== undefined}
                        onChange={e => onUpdate('toolTemperature', e.target.checked ? 0.2 : undefined)}
                      />
                      {t('Araç turlarında ayrı temperature')}
                    </label>
                    <span className="settings-hint">
                      {t(
                        "Model bir araç sonucunu işlerken (iş ortasında) bu değer kullanılır; düşük değer daha tutarlı araç çağrısı demek. Kapalıyken üstteki değer geçerli. Qwen gibi bazı modeller 0'a yakın değerde kendini tekrar eder.",
                      )}
                    </span>
                  </div>
                  {settings.toolTemperature !== undefined && (
                    <div className="settings-group">
                      <label>{t('Araç turu temperature')}</label>
                      <div className="settings-range">
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.05"
                          className="settings-slider"
                          value={settings.toolTemperature}
                          onChange={e => onUpdate('toolTemperature', parseFloat(e.target.value))}
                        />
                        <span className="settings-slider-val">{settings.toolTemperature}</span>
                      </div>
                    </div>
                  )}

                  <div className="settings-group">
                    <label>{t('Ajan profili')}</label>
                    <select
                      className="settings-input"
                      value={settings.promptProfile ?? 'full'}
                      onChange={e => onUpdate('promptProfile', e.target.value as SagentSettings['promptProfile'])}
                    >
                      <option value="full">{t('Tam — bütün araçlar ve ayrıntılı talimat')}</option>
                      <option value="compact">{t('Kompakt — kısa talimat, 8 temel araç (küçük modeller için)')}</option>
                    </select>
                    <span className="settings-hint">
                      {t(
                        'Kompakt: read/edit/write, glob, grep, bash, bash_output, todo_write (+ MCP araçları). Alt ajan, web, LSP ve skill aracı kapanır; /skill komutları yine çalışır.',
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Araç çağrı biçimi')}</label>
                    <select
                      className="settings-input"
                      value={settings.toolFormat ?? 'native'}
                      onChange={e => onUpdate('toolFormat', e.target.value as SagentSettings['toolFormat'])}
                    >
                      <option value="native">{t('Yerel tool calling (sağlayıcının kendi biçimi)')}</option>
                      <option value="json">{t('Katı JSON — şemayla kısıtlı çıktı')}</option>
                    </select>
                    <span className="settings-hint">
                      {t(
                        "Katı JSON: araçlar talimata yazılır, model her turda tek bir JSON nesnesiyle ya bir araç çağırır ya da yanıt verir. LM Studio / llama.cpp'de çıktı şemaya zorlanır (response_format): bozuk JSON ve eksik parametre üretilemez; LM Studio'da düşünme (reasoning) bu modda kapatılır, llama.cpp sağlayıcısında açık kalır (model önce düşünür, sonra şemaya uyan JSON yazar). Ollama'da şema gönderilmez (dönüştürücüsü argümanları bozuyor), biçim talimatla istenir; hatalı çağrı düzeltme turuyla onarılır. Her turda tek araç çalıştığı için yerel biçimden yavaştır; araç çağırmayı beceremeyen modeller için. Anthropic'te etkisiz.",
                      )}
                    </span>
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.notificationsEnabled} onChange={e => onUpdate('notificationsEnabled', e.target.checked)} />
                      {t('İşlem bittiğinde bildirim gönder')}
                    </label>
                  </div>

                  <div className="settings-group">
                    <label>{t('Reasoning (Düşünce Süreci)')}</label>
                    <select className="settings-input" value={settings.reasoningMode ?? 'low'} onChange={e => onUpdate('reasoningMode', e.target.value as any)}>
                      <option value="off">{t('Kapalı — direkt cevap (daha hızlı, ama bazı görevlerde daha zayıf)')}</option>
                      <option value="low">{t('Düşük (varsayılan)')}</option>
                      <option value="medium">{t('Orta')}</option>
                      <option value="high">{t('Yüksek — daha yavaş, daha derin düşünür')}</option>
                    </select>
                    <span className="settings-hint">
                      {t(
                        "LM Studio/OpenAI'da reasoning_effort, Ollama'da think olarak gönderilir; modelin desteklemesi gerekir. Ollama ve llama.cpp'de model yalnız komut ve tarayıcı sonuçlarını yorumlarken düşünür, dosya yazarken düşünmez.",
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Komut kabuğu (ajan ve terminal)')}</label>
                    <select
                      className="settings-input"
                      value={settings.shell ?? 'auto'}
                      onChange={e => onUpdate('shell', e.target.value as SagentSettings['shell'])}
                    >
                      <option value="auto">{t('Otomatik (Git Bash varsa o, yoksa PowerShell)')}</option>
                      <option value="bash">{t('Bash (Git Bash)')}</option>
                      <option value="powershell">{t('PowerShell')}</option>
                    </select>
                  </div>
                  {navigator.userAgent.includes('Windows') && (
                    <div className="settings-checkbox-group">
                      <label>
                        <input type="checkbox" checked={settings.sandbox ?? false} onChange={e => onUpdate('sandbox', e.target.checked)} />
                        {t('Ajan komutlarını kum havuzunda çalıştır')}
                      </label>
                      <span className="settings-hint">
                        {t(
                          'Komutlar yalnız proje ve çalışma alanı klasörlerine yazabilir; okuma serbest. Ağ kapatılmaz, curl.exe ve Invoke-WebRequest ile HTTPS çalışmaz; Git Bash çalışmadığı için ajanın kabuğu PowerShell olur. İlk komutta proje klasörüne kalıcı bir yazma izni eklenir (büyük projede birkaç saniye sürebilir).',
                        )}
                      </span>
                    </div>
                  )}
                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.crashReports ?? false} onChange={e => onUpdate('crashReports', e.target.checked)} />
                      {t('Çökmeleri kaydet')}
                    </label>
                    <span className="settings-hint">
                      {t(
                        'Ana süreç, arayüz ve yerel çökmeler bu bilgisayarda userData/crashes klasörüne yazılır; hiçbir yere gönderilmez. API anahtarı, istem ve dosya içeriği kaydedilmez. Yeniden başlatınca geçerli olur.',
                      )}
                    </span>
                  </div>
                  <div className="settings-group">
                    <label>{t('Web araması (web_search)')}</label>
                    <div className="settings-stack">
                      <select
                        className="settings-input"
                        value={settings.searchProvider ?? 'duckduckgo'}
                        onChange={e => onUpdate('searchProvider', e.target.value as SagentSettings['searchProvider'])}
                      >
                        <option value="duckduckgo">{t('DuckDuckGo (anahtarsız, sık aramada sınırlanabilir)')}</option>
                        <option value="searxng">{t('SearXNG (kendi sunucun)')}</option>
                        <option value="brave">{t('Brave Search API')}</option>
                      </select>
                      {settings.searchProvider === 'searxng' && (
                        <input
                          className="settings-input"
                          placeholder={t('http://127.0.0.1:8888')}
                          value={settings.searchUrl ?? ''}
                          onChange={e => onUpdate('searchUrl', e.target.value)}
                        />
                      )}
                      {settings.searchProvider === 'brave' && (
                        <input
                          className="settings-input"
                          type="password"
                          placeholder={t('API anahtarı')}
                          value={settings.searchKey ?? ''}
                          onChange={e => onUpdate('searchKey', e.target.value)}
                        />
                      )}
                    </div>
                    {settings.searchProvider === 'searxng' && (
                      <span className="settings-hint">
                        {t("SearXNG'nin settings.yml dosyasında")} <code>{t('formats')}</code> {t('listesine')} <code>{t('json')}</code> {t('eklenmiş olmalı.')}
                      </span>
                    )}
                  </div>
                  <div className="settings-group">
                    <label>{t('Anlamsal kod araması (embedding modeli)')}</label>
                    <div className="settings-stack">
                      <input
                        className="settings-input"
                        placeholder={t('boş = kapalı · ör. nomic-embed-text')}
                        value={settings.embedModel ?? ''}
                        onChange={e => onUpdate('embedModel', e.target.value)}
                      />
                      {!!settings.embedModel?.trim() && (
                        <input
                          className="settings-input"
                          placeholder={t('Sunucu: boş = yerel sağlayıcının adresi')}
                          value={settings.embedUrl ?? ''}
                          onChange={e => onUpdate('embedUrl', e.target.value)}
                        />
                      )}
                    </div>
                    <span className="settings-hint">
                      {t('Açıkken ajan')} <code>{t('codebase_search')}</code>{' '}
                      {t(
                        "ile kodu anlamına göre arar; indeks yerelde tutulur, yalnız değişen dosyalar yeniden işlenir. Ollama'da önce modeli indir (Model → Model indir:",
                      )}{' '}
                      <code>{t('nomic-embed-text')}</code>
                      {t("). LM Studio ya da llama.cpp'de embedding modeli yüklü sunucunun adresini yaz.")}
                    </span>
                  </div>
                </div>
              </>
            )}
            {tab === 'look' && (
              <>
                <div className="settings-rows">
                  <div className="settings-group">
                    <label>{t('Tema')}</label>
                    <div className="seg" role="group" aria-label={t('Tema')}>
                      {(
                        [
                          ['dark', t('Koyu')],
                          ['light', t('Açık')],
                          ['system', t('Sistem')],
                        ] as const
                      ).map(([v, l]) => (
                        <button key={v} aria-pressed={(settings.theme ?? 'dark') === v} onClick={() => onUpdate('theme', v)}>
                          {l}
                        </button>
                      ))}
                    </div>
                    <span className="settings-hint">{t("Sistem: Windows'un açık/koyu seçimini izler.")}</span>
                  </div>
                  <div className="settings-group">
                    <label>
                      {t('Dil')}
                      {lang === 'tr' ? ' · Language' : ''}
                    </label>
                    <div className="seg" role="group" aria-label={t('Dil')}>
                      {(
                        [
                          ['auto', t('Otomatik')],
                          ['tr', 'Türkçe'],
                          ['en', 'English'],
                        ] as const
                      ).map(([v, l]) => (
                        <button key={v} aria-pressed={langSetting === v} onClick={() => v !== langSetting && setLang(v)}>
                          {l}
                        </button>
                      ))}
                    </div>
                    <span className="settings-hint">
                      {t('Otomatik: Windows dili Türkçeyse Türkçe, değilse İngilizce. Değişince pencere yeniden yüklenir.')}
                    </span>
                  </div>
                  <div className="settings-group">
                    <label>{t('Arayüz boyutu')}</label>
                    <div className="settings-zoom">
                      <button className="b" aria-label={t('Küçült')} onClick={() => onUpdate('zoom', zoomStep(settings.zoom ?? 0, -1))}>
                        −
                      </button>
                      <output>{t('%{0}', zoomPercent(settings.zoom ?? 0))}</output>
                      <button className="b" aria-label={t('Büyüt')} onClick={() => onUpdate('zoom', zoomStep(settings.zoom ?? 0, 1))}>
                        +
                      </button>
                      <button className="b ghost" disabled={!settings.zoom} onClick={() => onUpdate('zoom', 0)}>
                        {t('Sıfırla')}
                      </button>
                    </div>
                    <span className="settings-hint">{t('Yazılar, editör ve terminal birlikte büyür. Kısayol: Ctrl = · Ctrl - · Ctrl 0.')}</span>
                  </div>
                </div>
              </>
            )}
            {tab === 'editor' && (
              <>
                <div className="settings-rows">
                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.autocomplete ?? true} onChange={e => onUpdate('autocomplete', e.target.checked)} />
                      {t('Yazarken Tab ile kod tamamlama önerisi')}
                    </label>
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.formatOnSave ?? false} onChange={e => onUpdate('formatOnSave', e.target.checked)} />
                      {t('Kaydederken biçimlendir')}
                    </label>
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.vim ?? false} onChange={e => onUpdate('vim', e.target.checked)} />
                      {t('Vim tuşları (:w kaydeder)')}
                    </label>
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.nextEdit ?? false} onChange={e => onUpdate('nextEdit', e.target.checked)} />
                      {t('Sonraki düzenleme tahmini (son değişikliklerine bakıp imleç çevresinde düzenleme önerir; Tab ile uygula)')}
                    </label>
                    <span className="settings-hint">{t('Her yazma arasında ajan modeline bir istek gider; yavaş yerel modelde kapalı tut.')}</span>
                    <TabStatsLine />
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.vision ?? false} onChange={e => onUpdate('vision', e.target.checked)} />
                      {t('Model görselleri anlar')}
                    </label>
                    <span className="settings-hint">
                      {t(
                        'Açıksa ajan tarayıcıdan ekran görüntüsü alabilir ve "Öğe seç" ile seçilen öğenin görüntüsü de gider. Görsel desteklemeyen modelde kapalı tut (istek hata verir).',
                      )}
                    </span>
                  </div>

                  <div className="settings-checkbox-group">
                    <label>
                      <input type="checkbox" checked={settings.autoMemory ?? true} onChange={e => onUpdate('autoMemory', e.target.checked)} />
                      {t('Otomatik hafıza')}
                    </label>
                    <span className="settings-hint">
                      {t(
                        "Ajan öğrendiklerini (tercihlerin, düzeltmelerin, proje kararları) ~/.claude/projects/<proje>/memory altına yazar ve MEMORY.md her yeni sohbette okunur; Claude Code ile ortak. Girişe # ile başlayan bir not yazıp Enter'a basarak CLAUDE.md dosyalarına kendin de ekleyebilirsin.",
                      )}
                    </span>
                  </div>

                  <div className="settings-group">
                    <label>{t('Tamamlama modeli')}</label>
                    <input
                      list="modelList"
                      className="settings-input"
                      value={settings.autocompleteModel ?? ''}
                      onChange={e => onUpdate('autocompleteModel', e.target.value)}
                      placeholder={t('Boş: ajan modeli kullanılır')}
                    />
                    <span className="settings-hint">
                      {t(
                        "Küçük bir kod modeli (ör. qwen2.5-coder 1.5B/7B) öneriyi çok hızlandırır; ajan modeliyle birlikte VRAM'e sığacak boyutta seç. Yerel sağlayıcıda FIM (fill-in-the-middle) destekleyen bir model gerekir. Ctrl+K satır içi düzenleme ajan modelini kullanır.",
                      )}
                    </span>
                  </div>
                </div>
              </>
            )}
            {tab === 'lsp' && (
              <>
                <LspSettings settings={settings} onUpdate={onUpdate} />
                <div className="settings-rows">
                  <div className="settings-group">
                    <label>{t('Düzenlemeden sonra tanı bekleme (saniye)')}</label>
                    {numberInput('lspWaitSec', 10, 1)}
                    <span className="settings-hint">
                      {t('Büyük projede sunucunun ilk analizi uzun sürebilir; tanılar gelmeden süre dolarsa ajan onları görmeden devam eder.')}
                    </span>
                  </div>
                </div>
              </>
            )}
            {tab === 'settings-permissions' && <PermissionSettings root={root} />}
            {tab === 'settings-subagents' && <SubagentSettings root={root} onOpenFile={onOpenFile} />}
            {tab === 'settings-agents' && <AgentSettings settings={settings} onUpdate={onUpdate} onRunInTerminal={onRunInTerminal} />}
            {tab === 'settings-mcp' && <McpSettings root={root} />}
            {tab === 'settings-plugins' && <PluginSettings root={root} />}
          </div>
          {/* Görev ve tamamlama modeli kutuları da bu listeyi kullanır; hangi bölüm açık olursa olsun durur. */}
          <datalist id="modelList">
            {localModels.map(m => (
              <option key={m.id} value={m.id} />
            ))}
            {settings.apiProvider === 'openai' && (
              <>
                <option value="gpt-4o" />
                <option value="gpt-4o-mini" />
              </>
            )}
            {settings.apiProvider === 'gemini' && (
              <>
                <option value="gemini-2.5-flash" />
                <option value="gemini-2.5-pro" />
              </>
            )}
            {settings.apiProvider === 'anthropic' && (
              <>
                <option value="claude-sonnet-5" />
                <option value="claude-opus-5-5" />
                <option value="claude-haiku-4-5-20251001" />
              </>
            )}
          </datalist>
        </div>
      </div>
    </div>
  );
};
