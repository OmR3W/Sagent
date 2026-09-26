/**
 * Native Function-Calling Şeması — toolParser.ts'teki TOOL_DEFS ile birebir eşleşir.
 * Sadece useNativeTools açıkken, sadece 'local' provider için kullanılır.
 */

export const NATIVE_TOOL_SCHEMA = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'Klasör içeriğini listeler. Kök dizin için dir boş bırakılabilir.',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string', description: 'Listelenecek klasör (boş = kök dizin)' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Bir dosyanın tam içeriğini okur.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Okunacak dosya yolu' } },
        required: ['file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_lines',
      description: 'Bir dosyanın belirli satır aralığını okur.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          start: { type: 'string', description: 'Başlangıç satır numarası' },
          end: { type: 'string', description: 'Bitiş satır numarası' },
        },
        required: ['file', 'start', 'end'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_outline',
      description: 'Bir dosyanın sadece fonksiyon/sınıf özetini okur (tam içerik değil).',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string' } },
        required: ['file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_file',
      description: 'Yeni dosya oluşturur veya var olanın tamamını üzerine yazar.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Yazılacak dosya yolu' },
          content: { type: 'string', description: 'Dosyanın tam içeriği' },
        },
        required: ['file', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'replace',
      description: 'Dosyada bir kod bloğunu başka bir blokla değiştirir (arama/değiştirme). Küçük değişikliklerde save_file yerine bunu tercih et.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          search: { type: 'string', description: 'Aranacak, dosyada birebir eşleşmesi gereken metin bloğu' },
          replace: { type: 'string', description: 'Yerine yazılacak metin bloğu' },
        },
        required: ['file', 'search', 'replace'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_file',
      description: 'Dosyanın sonuna içerik ekler.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['file', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Bir dosyayı siler.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string' } },
        required: ['file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_file',
      description: 'Bir dosyayı yeniden adlandırır veya taşır.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
        },
        required: ['from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'restore_file',
      description: 'Bir dosyayı en son checkpoint yedeğinden geri yükler.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string' } },
        required: ['file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Projede bir anahtar kelimeyi tüm dosyalarda arar.',
      parameters: {
        type: 'object',
        properties: { keyword: { type: 'string' } },
        required: ['keyword'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_ext',
      description: 'Projede bir anahtar kelimeyi sadece belirli uzantılı dosyalarda arar.',
      parameters: {
        type: 'object',
        properties: {
          ext: { type: 'string', description: 'Örn: .py, .ts' },
          keyword: { type: 'string' },
        },
        required: ['ext', 'keyword'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'map_project',
      description: 'Proje klasör yapısının mini bir haritasını çıkarır.',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'build_rag',
      description: 'Projeyi basit, anahtar kelime tabanlı RAG için indeksler.',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rag_search',
      description: 'İndekslenmiş projede anlamsal/anahtar kelime araması yapar.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_memory',
      description: 'Proje hakkında kalıcı hafızaya (.sagent_memory.md) not ekler.',
      parameters: {
        type: 'object',
        properties: { content: { type: 'string' } },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lsp_check',
      description: 'Bir TypeScript/JavaScript dosyasında sözdizimi/tip hatası kontrolü yapar.',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string' } },
        required: ['file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cargo_check',
      description: 'Rust projesinde "cargo check" çalıştırır.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_browser',
      description: 'Belirtilen URL üzerinde çalışan bir web sayfasının içeriğini okur (örn. localhost dev server).',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'İnternette arama yapar.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute',
      description: 'Terminalde tek seferlik, senkron bir komut çalıştırır (örn. testler, git komutları).',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'spawn_command',
      description: 'Uzun süre çalışacak, etkileşimli bir komutu (örn. "npm run dev") arka planda başlatır.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Bu süreç için benzersiz bir kimlik' },
          command: { type: 'string' },
        },
        required: ['id', 'command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_input',
      description: 'Daha önce spawn_command ile başlatılmış bir sürece girdi gönderir.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          input: { type: 'string' },
        },
        required: ['id', 'input'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delegate_task',
      description: 'Bir görevi belirli bir rolde (architect/coder/tester) çalışan bir alt ajana devreder.',
      parameters: {
        type: 'object',
        properties: {
          agent: { type: 'string', description: "'architect', 'coder' veya 'tester'" },
          model: { type: 'string', description: 'Opsiyonel, farklı bir model kullanılacaksa model id' },
          task: { type: 'string' },
        },
        required: ['agent', 'task'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_action',
      description: 'Bir web sayfasını gerçek bir tarayıcıda kontrol eder ve her eylemden sonra ekran görüntüsü döner (launch/click/type/scroll_down/scroll_up/close). Ekran 900x600 sabit.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: "'launch' | 'click' | 'type' | 'scroll_down' | 'scroll_up' | 'close'" },
          url: { type: 'string', description: "'launch' için gerekli" },
          x: { type: 'string', description: "'click' için gerekli" },
          y: { type: 'string', description: "'click' için gerekli" },
          text: { type: 'string', description: "'type' için gerekli" },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'view_window',
      description: 'Başlığında verilen metni içeren açık bir masaüstü penceresinin (örn. kullanıcının native uygulaması) o anki ekran görüntüsünü döner. Sadece gözlem içindir, tıklama/yazma yapılamaz.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Pencere başlığının tamamı veya bir kısmı' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_done',
      description: 'Görev tamamlandığında veya sadece sohbet ediliyorsa (başka araç gerekmiyorsa) çağrılır.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];
