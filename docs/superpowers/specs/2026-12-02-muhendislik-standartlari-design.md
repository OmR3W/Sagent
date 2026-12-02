# Mühendislik standartları (YAPILACAKLAR 40–44) — tasarım

## Amaç ve neden

2026-12-02'deki endüstri standartları karşılaştırmasında beş boşluk çıktı. Bu boşluklar özellik eksikliği değil, projenin bakımını ve dağıtımını zorlaştıran türden: satır sonları ve biçim tutarsız, sürüm numarası yok, arayüzde ve uçtan uca hiç test yok, çökmeler iz bırakmıyor. Hedef, Sagent'ı başkasına verilebilir ve güvenle değiştirilebilir bir proje haline getirmek.

## Hedefler

- **42. Biçimlendirme:**
  - Tüm depo tek bir biçimde ve LF satır sonlarıyla durur.
  - CI biçim bozulmasını yakalar.
- **43. Sürümleme:**
  - `package.json` sürümü 0.1.0 olur.
  - CHANGELOG.md eklenir.
  - Yerel `v0.1.0` etiketi atılır.
- **44. Test piramidi:** üç katman.
  - Arayüzün saf mantığı birim testleriyle korunur.
  - Uygulamanın açılıp bir mesaja yanıt verdiğini tek bir uçtan uca test doğrular.
  - Kapsam (coverage) CI çıktısında görünür.
- **41. Çökme raporlama:**
  - Ayarlarda bir seçenek olur, varsayılanı kapalıdır.
  - Açıkken ana süreç, arayüz ve yerel (native) çökmeler `userData/crashes/` altına yazılır.

## Hedef dışı

- **40. Dosya boyutu:** bu iş kapsamında hiçbir dosya bölünmez. Kural sürekli uygulanır: bir dosyaya dokunulduğunda, o işin parçası olan kısım ayrı dosyaya taşınır.
- **Çökme raporlarının gönderilmesi:** sunucu olmadığı için şimdilik yok. Gönderim eklenirse kullanıcı onayına bağlı olacak.
- **Bunlar da yapılmaz:**
  - Kapsam eşiği koyup CI'ı kırmak (şimdilik yalnızca rapor).
  - Vitest/Jest ya da React bileşeni render testleri.
  - Etiketi push etmek ve GitHub Release açmak (madde 28'e kalır).

## Ters hedefler (çalışsa bile başarısızlık sayılacak durumlar)

- Biçimlendirme commit'inin başka değişikliklerle karışması.
- Çökme kaydının API anahtarı, istem ya da dosya içeriği yazması.
- Uçtan uca testin gerçek kullanıcı profiline dokunması.
- Uçtan uca testin gerçek bir model veya ağ gerektirmesi.

## Kısıtlar

- Windows birincil platform. CI `windows-latest` üzerinde Node 24 ile çalışır ve `ELECTRON_SKIP_BINARY_DOWNLOAD=1` kullanır. Uçtan uca test Electron ikili dosyasını gerektirdiği için ya ayrı bir CI işinde çalışır ya da bu değişken o adımda kaldırılır.
- Testler çalıştırıcı olarak `node --test` kullanır. TS dosyaları node'un tip ayıklamasıyla doğrudan çalışır.
- `.tsx` dosyaları node ile çalıştırılamaz.
- Yeni arayüz metni `t()` üzerinden geçer ve İngilizcesi `src/i18n.en.ts`'e eklenir.
- Yeni özellikler ajana da tanıtılır (guide.ts). Çökme kaydı seçeneği de bu kurala dahil.
- Electron testlerinde `--user-data-dir` geçici bir klasör olmalı. Windows'ta APPDATA ortam değişkeni dikkate alınmıyor.

## Yaklaşımlar ve seçimler

**Biçimlendirici:**

- **Seçilen: Prettier 3.** Endüstri varsayılanı, editör desteği yaygın, kuralları oturmuş.
- **Elenen: oxfmt.** Hızlı ve oxlint ile aynı aileden, ama hâlâ 0.x sürümünde.
- **Elenen: Biome.** Kendi linter'ı oxlint ile çakışıyor.

**Uçtan uca test:**

- **Seçilen: `playwright-core`'un `_electron` API'si.** Standart araç ve tarayıcı indirmiyor.
- **Elenen: mevcut CDP betikleri + node:test.** Yeni bağımlılık gerektirmez, ama standart değil ve bakımı bize kalır.

**Arayüz birim testleri:** saf fonksiyonlar `.tsx` dosyalarından `.ts` modüllerine taşınır ve `node --test` ile `*.check.ts` dosyalarında test edilir. Yeni test çatısı eklenmez.

**Çökme yakalama:** Electron'un kendi `crashReporter`'ı `uploadToServer: false` ile kullanılır, `process` olayları ve renderer hataları da buna eklenir. Harici bir SDK (Sentry vb.) kullanılmaz.

## Kararlaştırılanlar

### Sıra

43 → 42 → 44 → 41. Her madde kendi commit'ine girer. 42'nin toplu biçimlendirme commit'i yalnızca biçim değişikliği içerir.

### 43 — Sürümleme

- `package.json` sürümü `0.1.0` olur.
- `CHANGELOG.md` "Keep a Changelog" düzenini kullanır ve tek bir `## [0.1.0] - 2026-12-02` bölümüyle başlar. Bu bölüm mevcut özellikleri kısaca özetler (sohbet/ajan, sağlayıcılar, IDE, headless, kum havuzu...).
- `v0.1.0` etiketi 42'nin biçimlendirme commit'inden sonra yerelde atılır. Push kullanıcının onayıyla yapılır.

### 42 — Biçimlendirme

Şu dosyalar eklenir:

- `.gitattributes` (`* text=auto eol=lf`; ikili dosyalar `binary` olarak işaretlenir).
- `.prettierrc`: depodaki baskın stile en yakın ayarlarla. Mevcut kod tek tırnak kullanıyor. Noktalı virgül klasöre göre değil dosyaya göre değişiyor: ~119 dosyanın 103'ünde var, `main.ts`, `dap.ts`, `debug.ts`, `ide.ts`, `tests.ts`, bench/ ve bin/ betiklerinde yok. Klasör bazlı `overrides` bu yüzden işe yaramaz; tek stil seçilir: noktalı virgüllü (çoğunluk). Biçimlendirme commit'i blame'den hariç tutulduğu için tek seferlik diff büyüklüğü sorun değil (benim kararım).
- `.prettierignore`: dist, dist-electron, release, node_modules, package-lock.json, test_proj, research_notes, reports, design/*.html.

Şu script'ler eklenir:

- `format` → `prettier --write .`
- `format:check` → `prettier --check .`

CI'a `format:check` adımı eklenir.

Biçimlendirme tek commit'te yapılır, ardından `git add --renormalize .` çalıştırılır. Bu commit'in hash'i `.git-blame-ignore-revs` dosyasına yazılır.

### 44 — Test piramidi

**Birim testler.** `turnTodos`/`latestTodos` ile `PANEL_LINK`/`linkBare`/`linkUrl` mantığı ayrı `.ts` modüllerine taşınır. Dosya adları builder'a kalır, örneğin `src/todos.ts` ve `src/links.ts`. Bileşenler bu modülleri import eder. Testler `src/*.check.ts` dosyalarında yazılır. `npm test` deseni `src/**/*.check.ts` dosyalarını da kapsayacak şekilde genişletilir.

**Kapsam.** `test:coverage` script'i `node --test --experimental-test-coverage` ile çalışır. CI testleri bu script ile çalıştırır, böylece kapsam tablosu logda görünür.

**Uçtan uca test.** Dosya `e2e/smoke.e2e.mjs`, script'i `test:e2e`. Test şu adımları izler:

1. `node:http` ile Ollama taklidi yapan bir sunucu açılır:
   - `/api/tags` sabit tek bir model döndürür.
   - `/api/chat` NDJSON akışıyla sabit bir yanıt döndürür, araç çağrısı yapmaz.
2. Geçici bir user-data-dir'e bu sunucuyu gösteren `sagent_settings.json` yazılır.
3. `_electron.launch` ile `--user-data-dir` verilerek uygulama açılır.
4. Bir mesaj gönderilir.
5. Sabit yanıt metninin sohbette göründüğü doğrulanır.
6. Uygulama kapatılır ve klasör silinir.

Testten önce `vite build` gerekir. Test `dist/` ve `dist-electron/` klasörlerini kullanır.

CI'da ayrı bir `e2e` işi açılır. Bu iş Electron ikili dosyasını indirir.

### 41 — Çökme raporlama

**Ayar.** `crashReports: boolean` ayarı eklenir, varsayılanı `false`. Arayüzde Ayarlar → Ajan sekmesinde, kum havuzu seçeneğinin altında açıklamalı bir onay kutusu olur (Genel sekmesi yok; benim kararım). Açıklama şöyle: "Çökmeleri bu bilgisayarda bir klasöre kaydeder; hiçbir yere gönderilmez".

**Açıkken ana süreç şunları yapar:**

- `crashReporter.start({ uploadToServer: false })` çağrılır. Native dump'lar Electron'un `crashDumps` yoluna düşer, bu yol `userData/crashes/` olarak ayarlanır.
- `process.on('uncaughtException' | 'unhandledRejection')` olayları `userData/crashes/<tarih>.log` dosyasına yazılır.
- `app.on('render-process-gone' | 'child-process-gone')` olayları da aynı dosyaya yazılır.
- Arayüzden gelen hatalar (ErrorBoundary `componentDidCatch`, `window.onerror`, `unhandledrejection`) yeni bir IPC kanalıyla ana sürece gönderilir ve aynı yere yazılır.

**Bir kaydın içeriği:**

- zaman
- uygulama sürümü
- Electron/Node sürümü
- işletim sistemi
- hata mesajı ve yığın izi
- sağlayıcı adı ve model adı

Ayarların geri kalanı, API anahtarı, istemler ve dosya içerikleri kayda girmez.

**Kapalıyken:** hiçbir yakalayıcı kurulmaz ve hiçbir dosya yazılmaz.

**Ayar değişimi:** `crashReporter` yeniden başlatılamadığı için ayar bir sonraki açılışta etkili olur. Arayüz bunu "yeniden başlatınca geçerli" diye belirtir.

**Ajana tanıtma:** guide.ts'e bir satır eklenir: çökme kayıtları açıksa `userData/crashes/` klasöründe tutulur.

**Test:** kayıt satırını üreten saf fonksiyon (anahtar/istem süzme dahil) `.check.ts` ile test edilir.

## Builder'a kalanlar

- Prettier'ın kalan ayarları (satır genişliği vb.). Diff'i en küçük tutan seçenek tercih edilir.
- Taşınacak saf fonksiyonların modül adları ve tam yerleri.
- Ollama taklidinin yanıt alanlarının ayrıntısı. `electron/agent/llm.ts` dosyasındaki Ollama ayrıştırıcısına (satır ~310) göre belirlenir.
- `sagent_settings.json` içinde sağlayıcı ve port için kullanılacak anahtarlar. `DEFAULT_SETTINGS`'te ne varsa o kullanılır.
- Ayarlar ekranında onay kutusunun tam yeri.
