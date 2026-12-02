# Mühendislik standartları (YAPILACAKLAR 40–44) Uygulama Planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sagent'a sürüm numarası, tek tip biçim ve satır sonları, arayüz birim testleri + uçtan uca test + kapsam raporu, isteğe bağlı yerel çökme kaydı eklemek.

**Architecture:** Her madde ayrı commit. Biçimlendirme, yapılandırma commit'i ve yalnızca biçim içeren toplu commit olarak iki adımda gelir. Arayüzün saf mantığı `.tsx`'ten `.ts` modüllerine taşınır ve mevcut `node --test` düzeniyle test edilir. Uçtan uca test Playwright `_electron` ile, sahte bir Ollama sunucusuna karşı, geçici bir profilde çalışır. Çökme kaydı Electron `crashReporter` (yükleme kapalı) ve süreç olaylarını `userData/crashes/` altına yazar; ayar kapalıyken hiçbir şey kurulmaz.

**Tech Stack:** Electron 43, React 19, Vite 8, TypeScript 6, node:test (Node 24 tip ayıklama), Prettier 3.10, playwright-core 1.65, oxlint.

**Spec:** `docs/superpowers/specs/2026-12-02-muhendislik-standartlari-design.md`

## Global Constraints

- Platform Windows. CI: `windows-latest`, Node 24.
- Test çalıştırıcısı `node --test`. Yeni test çatısı yok (Vitest/Jest yok).
- Tip denetimi: `npm run typecheck` (tsconfig.app.json + tsconfig.node.json). `tsc -p .` hiçbir şey denetlemez.
- Yeni arayüz metni `t()` ile yazılır, İngilizcesi `src/i18n.en.ts`'e eklenir.
- Yeni özellik `electron/agent/guide.ts`'e de yazılır.
- Electron'u çalıştıran her test geçici bir `--user-data-dir` kullanır. Gerçek profil (`%APPDATA%/sagent`) hiç okunmaz ve yazılmaz.
- Biçimlendirme commit'i yalnızca biçim içerir.
- Çökme kaydına API anahtarı, istem ve dosya içeriği girmez. Kayıtlar hiçbir yere gönderilmez.
- Etiket ve commit'ler push edilmez (kullanıcı onayı gerekir).
- Commit mesajları Türkçe ve depodaki düzende yazılır, sonuna `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` eklenir.

## Review Focus

1. **CI'da Electron'un açılması:** `node-pty` gibi yerel modüller Electron ABI'siyle uyuşmazsa ya da Electron ikilisi indirilmezse uygulama CI'da açılmaz. Beklenen: `e2e` işi `windows-latest`'te geçer. Görev 5 önce yerelde, sonra CI yapılandırmasıyla doğrulanır. Uygulama başlarken hata verirse test uygulamanın stderr'ini basar.
2. **Biçimlendirmenin davranış değiştirmesi:** Noktalı virgülsüz dosyalara noktalı virgül eklenmesi ASI'ye bağlı bir satırın anlamını değiştirebilir. Beklenen: format commit'inden sonra typecheck, lint, birim testleri ve e2e aynen geçer. Görev 3 bunu adım olarak çalıştırır.
3. **Renormalize ile ikili dosyaların bozulması:** `--renormalize` sırasında `.png` gibi dosyalar metin sayılırsa bozulur. Beklenen: ikili dosyalar değişmez. Görev 2 `.gitattributes`'ta ikili uzantıları işaretler, Görev 3 `git diff --stat -- '*.png'` boş çıktısını doğrular.
4. **Çökme kaydı yazılırken hata:** `crashes/` klasörü yoksa ya da yazma başarısız olursa yakalayıcının kendisi atmamalı, aksi halde döngüye girer. Beklenen: yazma hatası yutulur, uygulama Electron'un varsayılan davranışıyla devam eder. Görev 6'da test olarak var.
5. **Kayıtta sızıntı:** Hata mesajı ya da yığın izi bir anahtar içerebilir (ör. `Authorization: Bearer sk-...` içeren bir HTTP hata metni). Beklenen: kayıtta `sk-…`, `Bearer …`, `api_key=…` maskelenir. Görev 6'da test olarak var.

---

### Task 1: Sürümleme (madde 43)

**Files:**

- Modify: `package.json` (`"version": "0.0.0"` → `"0.1.0"`)
- Create: `CHANGELOG.md`

**Interfaces:**

- Produces: `package.json` sürümü `0.1.0`. Görev 6 `app.getVersion()` ile bunu okur.

- [ ] **Step 1: Set the version**

`package.json`'da `"version": "0.1.0"`. Ardından `npm install --package-lock-only` çalıştırılır, kilit dosyasındaki sürüm de güncellenir.

- [ ] **Step 2: Write `CHANGELOG.md`**

"Keep a Changelog" düzeninde bir başlık ve açıklama satırı, ardından `## [Unreleased]` (boş) ve `## [0.1.0] - 2026-12-02`. 0.1.0 bölümü `### Added` altında git log'daki büyük özellikleri birer satırla özetler:

- sohbet + ajan döngüsü
- LM Studio/Ollama/llama.cpp/Anthropic sağlayıcıları
- Monaco IDE, LSP, hata ayıklayıcı
- MCP/eklentiler/alt ajanlar/ACP
- headless `sagent -p`
- bench
- test gezgini ve çok köklü çalışma alanı
- Windows kum havuzu
- canlı HTML önizleme ve Görevler kartı

Dil Türkçe.

- [ ] **Step 3: Verify**

Run: `node -p "require('./package.json').version"` → Expected: `0.1.0`
Run: `npm run typecheck && npm test` → Expected: hatasız, 17 test geçer.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json CHANGELOG.md
git commit -m "Sürümleme: 0.1.0 ve CHANGELOG.md (semver; etiket biçimlendirmeden sonra)"
```

---

### Task 2: Prettier ve satır sonu yapılandırması (madde 42, 1/2)

**Files:**

- Create: `.gitattributes`, `.prettierrc.json`, `.prettierignore`
- Modify: `package.json` (devDependency `prettier@^3.10.1`, script'ler `format`, `format:check`)
- Modify: `.github/workflows/ci.yml` (`npm run format:check` adımı, `lint`'ten sonra)

**Interfaces:**

- Produces: `npm run format` (`prettier --write .`), `npm run format:check` (`prettier --check .`).

- [ ] **Step 1: Install Prettier**

Run: `npm install -D prettier@^3.10.1`

- [ ] **Step 2: Write `.gitattributes`**

```
* text=auto eol=lf
*.png binary
*.ico binary
*.jpg binary
*.gif binary
*.woff2 binary
*.exe binary
```

- [ ] **Step 3: Write `.prettierrc.json`**

Ayarlar:

- `"singleQuote": true`
- `"semi": true`
- `"arrowParens": "avoid"`
- `"trailingComma": "all"`
- `"endOfLine": "lf"`

`printWidth` için 120, 140 ve 160 sırayla denenir: her biri için `npx prettier --write . && git diff --shortstat && git checkout -- .` çalıştırılır, en az satır değiştireni seçilir. Deneme Step 4'teki ignore dosyası yazıldıktan sonra yapılır.

- [ ] **Step 4: Write `.prettierignore`**

```
dist
dist-electron
release
node_modules
package-lock.json
test_proj
examples
research_notes
reports
design/*.html
bench/results
*.log
```

- [ ] **Step 5: Add scripts and CI step**

`package.json` script'leri `"format": "prettier --write ."` ve `"format:check": "prettier --check ."`. `ci.yml`'de `- run: npm run lint` satırından sonra `- run: npm run format:check`. Bu adım Görev 3'e kadar CI'da kırmızı kalır, ikisi arka arkaya push edilmeyecek.

- [ ] **Step 6: Verify config is valid**

Run: `npx prettier --check package.json`
Expected: çıkış kodu 0 ya da yalnızca "Code style issues" uyarısı. Yapılandırma ayrıştırma hatası olmamalı.

- [ ] **Step 7: Commit**

```bash
git add .gitattributes .prettierrc.json .prettierignore package.json package-lock.json .github/workflows/ci.yml
git commit -m "Biçimlendirici: Prettier yapılandırması, .gitattributes (LF), npm run format / format:check ve CI biçim denetimi"
```

---

### Task 3: Tüm depoyu biçimlendirme ve v0.1.0 etiketi (madde 42, 2/2)

**Files:**

- Modify: Prettier'ın kapsadığı tüm dosyalar (yalnızca biçim)
- Create: `.git-blame-ignore-revs`

**Interfaces:**

- Consumes: Görev 2'deki `npm run format`.

- [ ] **Step 1: Format and renormalize**

Run: `npm run format && git add --renormalize . && git add -A`

- [ ] **Step 2: Verify nothing broke and binaries are untouched**

Run: `npm run typecheck && npm run lint && npm test && npm run format:check`
Expected: hepsi geçer.
Run: `git diff --cached --stat -- '*.png'`
Expected: boş çıktı.

- [ ] **Step 3: Verify the build**

Run: `npx vite build`
Expected: hatasız biter. Görev 5 tamamlandıktan sonra e2e de bu commit üzerinde geçmeli (Review Focus 2).

- [ ] **Step 4: Commit formatting only**

```bash
git commit -m "Biçimlendirme: tüm depo Prettier ile biçimlendirildi ve satır sonları LF'e çevrildi (yalnız biçim, davranış değişikliği yok)"
```

- [ ] **Step 5: Ignore it in blame**

`.git-blame-ignore-revs` dosyasına bir yorum satırı (`# Prettier toplu biçimlendirme`) ve Step 4 commit'inin tam hash'i (`git rev-parse HEAD`) yazılır. Yerelde de etkin olması için `git config blame.ignoreRevsFile .git-blame-ignore-revs` çalıştırılır.

```bash
git add .git-blame-ignore-revs
git commit -m "git blame toplu biçimlendirme commit'ini atlasın"
```

- [ ] **Step 6: Tag**

Run: `git tag -a v0.1.0 -m "Sagent 0.1.0"` ve ardından `git tag -n v0.1.0`
Expected: etiket görünür. Push yok.

---

### Task 4: Arayüz birim testleri ve kapsam (madde 44, 1/2)

**Files:**

- Create: `src/todos.ts`, `src/links.ts`, `src/todos.check.ts`, `src/links.check.ts`
- Modify: `src/components/PlanPane.tsx` (`latestTodos`, `turnTodos` buraya taşınır)
- Modify: `src/components/MessageBubble.tsx` (`PANEL_LINK`, `BARE_LOCAL`, `linkBare` ve inline code'daki yerel URL regex'i buraya taşınır)
- Modify: `src/components/ChatArea.tsx` ve `latestTodos`/`turnTodos`'u `./PlanPane`'den import eden diğer dosyalar (import yolu `../todos`)
- Modify: `tsconfig.app.json` (`"exclude": ["src/**/*.check.ts"]`), `tsconfig.node.json` (`include`'a `"src/**/*.check.ts"`)
- Modify: `package.json` script'leri, `.github/workflows/ci.yml`

**Interfaces:**

- Produces:
  - `src/todos.ts`:
    - `export const latestTodos: (messages: Message[]) => Todo[] | null`
    - `export const turnTodos: (messages: Message[]) => Todo[] | null`
    - Gövdeler PlanPane.tsx'teki gibi kalır. Yalnızca `import type` kullanılır.
  - `src/links.ts`:
    - `export const PANEL_LINK: RegExp` (değer aynı)
    - `export const LOCAL_URL: RegExp` (inline code için olan `/^(file:\/\/\/|sagent-preview:\/\/|https?:\/\/(localhost|127\.0\.0\.1)\b)\S*$/i`)
    - `export const linkBare: (md: string) => string` (`BARE_LOCAL` modül içinde kalır)
    - Hiç import yok.
  - `MessageBubble.tsx`'te `linkUrl` kalır, çünkü `react-markdown`'a bağlı.

- [ ] **Step 1: Write the failing tests**

`src/todos.check.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestTodos, turnTodos } from './todos.ts';
import type { Message } from './types.ts';

const plan = (id: string, todos: unknown[]): Message[] => [
  { role: 'assistant', content: '', toolCalls: [{ id, name: 'todo_write', args: { todos } }] } as Message,
  { role: 'tool', content: 'ok', toolCallId: id, meta: { todos } } as Message,
];
const A = [{ content: 'a', status: 'completed' }];
const B = [{ content: 'b', status: 'in_progress' }];

test('latestTodos returns the last list', () => {
  assert.deepEqual(latestTodos([...plan('1', A), ...plan('2', B)]), B);
});
test('latestTodos returns null without todo_write', () => {
  assert.equal(latestTodos([{ role: 'user', content: 'hi' } as Message]), null);
});
test('turnTodos ignores lists from before the last user message', () => {
  assert.equal(turnTodos([...plan('1', A), { role: 'user', content: 'next' } as Message]), null);
});
test('turnTodos returns the list written after the last user message', () => {
  assert.deepEqual(turnTodos([{ role: 'user', content: 'go' } as Message, ...plan('1', B)]), B);
});
```

Mesaj alan adları (`toolCallId`, `meta.todos`) `src/types.ts` ve PlanPane'deki `latestTodos` gövdesine göre düzeltilir. Testler, fonksiyonun bugün okuduğu yapıyı kurmalıdır.

`src/links.check.ts`:

````ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_LINK, LOCAL_URL, linkBare } from './links.ts';

test('PANEL_LINK accepts local targets', () => {
  for (const u of [
    'C:\\a\\b.html',
    'C:/a/b.html',
    '/home/x.html',
    'file:///C:/a.html',
    'sagent-preview://local/C:/a.html',
    'http://localhost:5173',
    'http://127.0.0.1:8080/x',
    'http://[::1]:3000',
  ])
    assert.ok(PANEL_LINK.test(u), u);
});
test('PANEL_LINK rejects remote and look-alike hosts', () => {
  for (const u of ['https://example.com', 'http://localhost.evil.com', 'javascript:alert(1)', 'mailto:a@b.c']) assert.ok(!PANEL_LINK.test(u), u);
});
test('linkBare wraps bare local URLs and trims trailing punctuation', () => {
  assert.equal(linkBare('Aç: file:///C:/x/a.html.'), 'Aç: <file:///C:/x/a.html>.');
  assert.equal(linkBare('http://localhost:5173 çalışıyor'), '<http://localhost:5173> çalışıyor');
});
test('linkBare leaves fenced code and remote URLs alone', () => {
  const md = '```\nfile:///C:/a.html\n```\nhttps://example.com';
  assert.equal(linkBare(md), md);
});
test('LOCAL_URL matches only a whole local URL', () => {
  assert.ok(LOCAL_URL.test('http://localhost:3000/a'));
  assert.ok(!LOCAL_URL.test('see http://localhost:3000'));
});
````

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test src/todos.check.ts src/links.check.ts`
Expected: FAIL, `Cannot find module './todos.ts'` / `'./links.ts'`.

- [ ] **Step 3: Move the functions**

`src/todos.ts` ve `src/links.ts`'i Interfaces'taki imzalarla oluştur. Gövdeler aynen taşınır. Bileşenler artık bu modüllerden import eder. PlanPane.tsx bu iki fonksiyonu yeniden export etmez, onları kullanan her import güncellenir (`grep -rn "latestTodos\|turnTodos" src`).

`tsconfig.app.json`'a `"exclude": ["src/**/*.check.ts"]`, `tsconfig.node.json` `include`'ına `"src/**/*.check.ts"` eklenir. Böylece `node:test` tipleri check dosyalarında çözülür.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test src/todos.check.ts src/links.check.ts`
Expected: PASS (9 test).
Bir `linkBare` testi bugünkü davranışla çelişirse bu bir taşıma görevi olduğu için fonksiyon değiştirilmez; çelişki kullanıcıya raporlanır.

- [ ] **Step 5: Wire scripts and CI**

`package.json`:

- `"test": "node --test \"electron/**/*.check.ts\" \"src/**/*.check.ts\""`
- `"test:coverage": "node --test --experimental-test-coverage \"electron/**/*.check.ts\" \"src/**/*.check.ts\""`

`ci.yml`'de `- run: npm test` yerine `- run: npm run test:coverage` gelir.

- [ ] **Step 6: Verify all**

Run: `npm run typecheck && npm run lint && npm run format:check && npm run test:coverage`
Expected: hepsi geçer. Çıktının sonunda "start of coverage report" tablosu görünür.

Run: `npx vite build`
Expected: hatasız.

- [ ] **Step 7: Commit**

```bash
git add src package.json tsconfig.app.json tsconfig.node.json .github/workflows/ci.yml
git commit -m "Arayüz birim testleri: Görevler ve yerel bağlantı mantığı .ts modüllerine taşındı ve node:test ile denetleniyor; npm run test:coverage, CI kapsam raporunu gösterir"
```

---

### Task 5: Uçtan uca duman testi (madde 44, 2/2)

**Files:**

- Create: `e2e/fake-ollama.mjs`, `e2e/smoke.e2e.mjs`
- Modify: `package.json` (devDependency `playwright-core@^1.65.2`, script `test:e2e`), `.github/workflows/ci.yml` (yeni `e2e` işi)

**Interfaces:**

- Produces:
  - `e2e/fake-ollama.mjs`: `export function startFakeOllama(reply: string): Promise<{ port: number, requests: string[], close(): Promise<void> }>`
  - `npm run test:e2e` → `vite build && node --test e2e/`

- [ ] **Step 1: Install**

Run: `npm install -D playwright-core@^1.65.2`

- [ ] **Step 2: Write the fake server**

`node:http` ile `127.0.0.1:0` üzerinde açılır. Her isteğin `METHOD path` bilgisi `requests` dizisine eklenir. Yanıtlar:

| İstek              | Yanıt                                                                               |
| ------------------ | ----------------------------------------------------------------------------------- |
| `GET /api/version` | `{"version":"0.0.0"}`                                                               |
| `GET /api/tags`    | `{"models":[{"name":"fake:latest","model":"fake:latest","size":1,"details":{}}]}`   |
| `GET /api/ps`      | `{"models":[]}`                                                                     |
| `POST /api/show`   | `{"model_info":{"fake.context_length":8192},"capabilities":["completion","tools"]}` |
| `POST /api/chat`   | `application/x-ndjson`, iki satır (aşağıda)                                         |
| diğer her şey      | `200 {}`                                                                            |

`/api/chat`'in iki satırı:

1. `{"message":{"role":"assistant","content":<reply>},"done":false}`
2. `{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":2}`

Alan adları `electron/agent/llm.ts` (`ollamaChat`, `ollama.models/loaded/…`) ile karşılaştırılır. Uygulamanın gerçekten çağırdığı başka bir uç nokta varsa (`requests` ile görülür) bu tabloya eklenir.

- [ ] **Step 3: Write the smoke test**

`e2e/smoke.e2e.mjs`, `node:test` ile tek test `app opens and answers a message` içerir:

1. `startFakeOllama('E2E_OK merhaba')` ile sahte sunucu açılır.
2. `mkdtemp` ile iki klasör oluşturulur: `profile` ve `project` (içine `README.md`).
3. `profile/sagent_settings.json` yazılır:

   ```json
   {
     "apiProvider": "ollama",
     "localPort": <port>,
     "apiModel": "fake:latest",
     "lastProjectPath": "<project>",
     "autocomplete": false,
     "unloadOtherModels": false,
     "notificationsEnabled": false
   }
   ```

   Anahtarlar `src/types.ts` `DEFAULT_SETTINGS`'te olmalı, yoksa `loadSettings` siler.

4. Uygulama başlatılır: `const app = await _electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: repoRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '' } })`. `_electron` `playwright-core`'dan gelir. Uygulamanın stdout/stderr'i `app.process()` üzerinden test çıktısına aktarılır (Review Focus 1).
5. `const page = await app.firstWindow()`, ardından `page.locator('textarea').first().fill('selam')` ve `page.locator('button.b.pri').click()`.
6. `await page.locator('.assistant-text', { hasText: 'E2E_OK' }).waitFor({ timeout: 30_000 })`.
7. `assert.ok(fake.requests.some(r => r.startsWith('POST /api/chat')))`.
8. `finally` bloğunda `app.close()`, `fake.close()` ve iki klasörün `rm({ recursive: true, force: true })` ile silinmesi.

Uygulama açılışta bir karşılama/proje seçimi ekranı gösterirse, onu geçen en kısa tıklama eklenir. Gerekirse `textarea` seçicisi daraltılır.

- [ ] **Step 4: Add the script**

`"test:e2e": "vite build && node --test e2e/"`

- [ ] **Step 5: Run it locally**

Run: `npm run test:e2e`
Expected: `# pass 1`. Gerçek profilde değişiklik olmaz: `%APPDATA%/sagent/sagent_settings.json` dosyasının değiştirilme zamanı testten önce ve sonra aynıdır, bu da test adımı olarak kontrol edilir.

- [ ] **Step 6: Prove it can fail**

`smoke.e2e.mjs`'deki beklenen metin geçici olarak `E2E_YOK` yapılır ve `npm run test:e2e` çalıştırılır.
Expected: FAIL (timeout). Ardından metin geri alınır.

- [ ] **Step 7: CI job**

`ci.yml`'e `check` işiyle aynı adımlardan oluşan bir `e2e` işi eklenir: checkout, setup-node, `npm ci`, `npm run test:e2e`. Bu işte `ELECTRON_SKIP_BINARY_DOWNLOAD` tanımlanmaz. `runs-on: windows-latest`. Push kullanıcı onayına bağlı olduğu için CI sonucu ilk push'ta görülür. Kırmızı çıkarsa Review Focus 1'e bakılır.

- [ ] **Step 8: Commit**

```bash
git add e2e package.json package-lock.json .github/workflows/ci.yml
git commit -m "Uçtan uca duman testi: Playwright ile uygulama geçici profilde açılır, sahte Ollama sunucusuna mesaj gönderip yanıtı görür (npm run test:e2e; CI'da ayrı iş)"
```

---

### Task 6: İsteğe bağlı yerel çökme kaydı (madde 41)

**Files:**

- Create: `electron/crash.ts`, `electron/crash.check.ts`
- Modify: `src/types.ts` (`SagentSettings.crashReports?: boolean`, `DEFAULT_SETTINGS.crashReports: false`)
- Modify: `electron/main.ts` (`loadSettings()`'ten hemen sonra kurulum, `crash-log` IPC)
- Modify: `public/preload.js` (`crashLog: (kind, message, stack) => ipcRenderer.send('crash-log', kind, message, stack)`)
- Modify: `src/components/ErrorBoundary.tsx` (`componentDidCatch` → `window.sagentAPI.crashLog('renderer', error.message, error.stack + errorInfo.componentStack)`)
- Modify: `src/main.tsx` (`window.addEventListener('error' | 'unhandledrejection', …)` → `crashLog`)
- Modify: `src/components/SettingsModal.tsx` (kum havuzu kutusunun altına onay kutusu ve ipucu)
- Modify: `src/i18n.en.ts`, `electron/agent/guide.ts`

**Interfaces:**

- Consumes: `app.getVersion()` (Görev 1 sonrası `0.1.0`), `settings.apiProvider`, `settings.apiModel`.
- Produces (`electron/crash.ts`):
  - `export type CrashContext = { version: string; electron: string; node: string; os: string; provider: string; model: string }`
  - `export function redact(text: string): string`
  - `export function crashEntry(kind: string, message: string, stack: string | undefined, ctx: CrashContext, now?: Date): string`
  - `export function installCrashLog(dir: string, ctx: () => CrashContext): (kind: string, message: string, stack?: string) => void`

  `crashEntry` şu bloğu döndürür:

  ```
  === <ISO zaman> <kind>
  Sagent <version> · Electron <electron> · Node <node> · <os> · <provider>/<model>
  <redact(message)>
  <redact(stack)>
  ```

  `installCrashLog` şunları yapar:
  - `app.setPath('crashDumps', dir)`
  - `crashReporter.start({ uploadToServer: false })`
  - `process.on('uncaughtExceptionMonitor')` (varsayılan davranışı değiştirmez)
  - `process.on('unhandledRejection')`
  - `app.on('render-process-gone')` ve `app.on('child-process-gone')`

  Dönen `write` fonksiyonu girdiyi `dir/<YYYY-MM-DD>.log` dosyasına `appendFileSync` ile ekler; klasörü önce `mkdirSync({ recursive: true })` ile oluşturur. Kendisi asla atmaz (try/catch, hata yutulur). Aynı süreçte aynı `kind+message+stack` ikinci kez yazılmaz (bir `Set`; render döngüsündeki hata dosyayı şişirmesin).

- [ ] **Step 1: Write the failing tests**

`electron/crash.check.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crashEntry, redact } from './crash.ts';

const ctx = { version: '0.1.0', electron: '43.0.0', node: '24.13.1', os: 'win32 10.0.26300', provider: 'ollama', model: 'qwen3:27b' };

test('crashEntry has time, versions, provider/model, message and stack', () => {
  const e = crashEntry('main', 'boom', 'Error: boom\n    at x (a.ts:1:1)', ctx, new Date('2026-12-02T10:00:00Z'));
  assert.match(e, /^=== 2026-12-02T10:00:00\.000Z main$/m);
  assert.match(e, /Sagent 0\.1\.0 · Electron 43\.0\.0 · Node 24\.13\.1 · win32 10\.0\.26300 · ollama\/qwen3:27b/);
  assert.match(e, /^boom$/m);
  assert.match(e, /at x \(a\.ts:1:1\)/);
});
test('redact masks keys and tokens', () => {
  const s = redact('Authorization: Bearer abc.def-123 key sk-ant-REALKEY1234567890 ghp_ABCDEFGHIJKLMNOPQRST url?api_key=SECRET123&x=1');
  for (const secret of ['abc.def-123', 'sk-ant-REALKEY1234567890', 'ghp_ABCDEFGHIJKLMNOPQRST', 'SECRET123']) assert.ok(!s.includes(secret), secret);
  assert.ok(s.includes('url?api_key='));
});
test('crashEntry redacts message and stack', () => {
  assert.ok(!crashEntry('main', 'HTTP 401 sk-ant-REALKEY1234567890', undefined, ctx).includes('REALKEY'));
});
```

Klasörü olmayan bir yola yazmayı ve aynı girdinin tekrarını test etmek için `installCrashLog` Electron'a bağlıdır, node:test'te çağrılamaz. Bu yüzden dosyaya yazma `export function appendCrash(dir: string, entry: string, seen: Set<string>): void` adında ayrı bir saf fonksiyon olur ve `installCrashLog` onu kullanır. Testleri:

```ts
test('appendCrash creates the folder, writes once per entry, never throws', () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'crash-')), 'yok', 'crashes');
  const seen = new Set<string>();
  appendCrash(dir, 'X', seen);
  appendCrash(dir, 'X', seen);
  appendCrash(dir, 'Y', seen);
  const [f] = readdirSync(dir);
  assert.equal(readFileSync(path.join(dir, f), 'utf8').match(/X/g)?.length, 1);
  assert.doesNotThrow(() => appendCrash('\0geçersiz', 'Z', seen));
});
```

`node:fs`, `node:os` ve `node:path` import'ları dosyanın başına eklenir. `appendCrash` Interfaces listesine de eklenmiş sayılır.

- [ ] **Step 2: Run to verify failure**

Run: `node --test electron/crash.check.ts`
Expected: FAIL, `Cannot find module './crash.ts'`.

- [ ] **Step 3: Implement `electron/crash.ts`**

`redact`, `crashEntry`, `appendCrash` ve `installCrashLog` Interfaces'taki imzalarla yazılır. `redact` maskelenecek desenler:

- `Bearer <token>`
- `sk-…`
- `ghp_…`/`gho_…`/`github_pat_…`
- `xox[abp]-…`
- `(api[_-]?key|token|secret|password)=<değer>`

Değer `***` olur, anahtar adı kalır. `electron` yalnızca `installCrashLog` içinde kullanılır ve en üstte import edilir. Bu, node:test'te sorun çıkarırsa (Electron dışında `electron` modülü yalnızca bir yol string'i döndürür, import atmaz) bırakılır.

- [ ] **Step 4: Run tests**

Run: `node --test electron/crash.check.ts`
Expected: PASS (4 test).

- [ ] **Step 5: Wire into the app**

- `src/types.ts`: `crashReports?: boolean` ve `DEFAULT_SETTINGS.crashReports: false`.
- `electron/main.ts`, `app.whenReady` içinde `loadSettings()`'ten hemen sonra, `let crashWrite: ((kind: string, message: string, stack?: string) => void) | null = null` ile: `if (settings.crashReports) crashWrite = installCrashLog(path.join(app.getPath('userData'), 'crashes'), () => ({ version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, os: `${process.platform} ${os.release()}`, provider: settings.apiProvider, model: settings.apiModel }))`. Headless (`-p`) yolu da bundan sonra geldiği için kapsanır.
- `ipcMain.on('crash-log', (_e, kind, message, stack) => crashWrite?.(String(kind), String(message), stack && String(stack)))`.
- `preload.js`, `ErrorBoundary.tsx`, `main.tsx`: Files listesindeki gibi. `main.tsx`'te `unhandledrejection` için `reason?.message ?? String(reason)` kullanılır.
- `SettingsModal.tsx`: kum havuzu `settings-checkbox-group`'unun hemen altına aynı yapıda bir kutu: `settings.crashReports ?? false` / `onUpdate('crashReports', …)`. Platform koşulu yok.
  - Etiket: `t('Çökmeleri kaydet')`
  - İpucu: `t('Ana süreç, arayüz ve yerel çökmeler bu bilgisayarda userData/crashes klasörüne yazılır; hiçbir yere gönderilmez. API anahtarı, istem ve dosya içeriği kaydedilmez. Yeniden başlatınca geçerli olur.')`
- `src/i18n.en.ts`:
  - `"Çökmeleri kaydet": "Record crashes"`
  - İpucunun İngilizcesi: `"Main process, UI and native crashes are written to the userData/crashes folder on this computer; nothing is sent anywhere. API keys, prompts and file contents are not recorded. Takes effect after restart."`
- `electron/agent/guide.ts` Settings bölümüne şu satır eklenir: `- Crash records (Settings → Agent, off by default): when on, crashes are written to the crashes folder in Sagent's user data folder and never sent; takes effect after restart.`

- [ ] **Step 6: Verify end to end by hand**

1. `npx vite build` çalıştırılır.
2. Geçici profilde `sagent_settings.json` içine `{"crashReports": true}` yazılır.
3. Uygulama o profille açılır (Global Constraints'teki `--user-data-dir`). DevTools konsolunda `setTimeout(() => { throw new Error('crash-test sk-ant-ABCDEFGHIJ1234567890') })` çalıştırılır.
4. Uygulama kapatılır.

Expected: `profile/crashes/<bugün>.log` dosyasında `renderer` girdisi ve `crash-test` metni var, `ABCDEFGHIJ` yok.

Aynı denemeyi `crashReports` olmadan yap. Expected: `crashes/` klasörü oluşmaz.

- [ ] **Step 7: Verify all**

Run: `npm run typecheck && npm run lint && npm run format:check && npm run test:coverage && npm run test:e2e`
Expected: hepsi geçer. `agent.check.ts`'in rehber denetimleri de dahil.

- [ ] **Step 8: Commit**

```bash
git add electron/crash.ts electron/crash.check.ts electron/main.ts electron/agent/guide.ts public/preload.js src
git commit -m "Çökme kaydı: Ayarlar → Ajan'daki seçenek açıksa ana süreç, arayüz ve yerel çökmeler userData/crashes altına yazılır (anahtarlar maskelenir, hiçbir yere gönderilmez; yeniden başlatınca geçerli)"
```

---

### Madde 40 — Dosya boyutu

Bu planda görev yok. Kural, sonraki işlerde bir dosyaya dokunulduğunda uygulanır (bkz. spec "Hedef dışı").
