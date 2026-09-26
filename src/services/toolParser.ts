/**
 * Tool Parser — Parses ALL tools from model output and returns them in order.
 * Critical fix: replaces else-if chain with sequential execution.
 */
import type { ToolMatch } from '../types';

interface ToolDef {
  type: string;
  regex: RegExp;
  extract: (m: RegExpMatchArray) => Record<string, string>;
}

const TOOL_DEFS: ToolDef[] = [
  {
    type: 'replace',
    regex: /<replace file="([^"]+)">[\s\S]*?<search_block>\n?([\s\S]*?)\n?<\/search_block>[\s\S]*?<replace_block>\n?([\s\S]*?)\n?<\/replace_block>[\s\S]*?<\/replace>/g,
    extract: m => ({ file: m[1], search: m[2], replace: m[3] }),
  },
  {
    type: 'execute',
    regex: /<execute>([\s\S]*?)<\/execute>/g,
    extract: m => ({ command: m[1].trim() }),
  },
  {
    type: 'web_search',
    regex: /<web_search>([\s\S]*?)<\/web_search>/g,
    extract: m => ({ query: m[1].trim() }),
  },
  {
    type: 'read_file',
    regex: /<read_file>(?:([\s\S]*?)<\/read_file>|(?:\s*\/?>))/g,
    extract: m => ({ file: (m[1] || '').trim() }),
  },
  {
    type: 'list_dir',
    regex: /<list_dir>(?:([\s\S]*?)<\/list_dir>|(?:\s*\/?>))/g,
    extract: m => ({ dir: (m[1] || '').trim() }),
  },
  {
    type: 'read_lines',
    regex: /<read_lines\s+file="([^"]+)"\s+start="(\d+)"\s+end="([^"]+)"\s*\/?>/g,
    extract: m => ({ file: m[1], start: m[2], end: m[3] }),
  },
  {
    type: 'append_file',
    regex: /<append_file\s+file="([^"]+)">\n?([\s\S]*?)\n?<\/append_file>/g,
    extract: m => ({ file: m[1], content: m[2] }),
  },
  {
    type: 'delete_file',
    regex: /<delete_file>(?:([\s\S]*?)<\/delete_file>|(?:\s*\/?>))/g,
    extract: m => ({ file: (m[1] || '').trim() }),
  },
  {
    type: 'rename_file',
    regex: /<rename_file\s+from="([^"]+)"\s+to="([^"]+)"\s*\/>/g,
    extract: m => ({ from: m[1], to: m[2] }),
  },
  {
    type: 'read_outline',
    regex: /<read_outline>(?:([\s\S]*?)<\/read_outline>|(?:\s*\/?>))/g,
    extract: m => ({ file: (m[1] || '').trim() }),
  },
  {
    type: 'search_ext',
    regex: /<search_ext\s+ext="([^"]+)">([\s\S]*?)<\/search_ext>/g,
    extract: m => ({ ext: m[1], keyword: (m[2] || '').trim() }),
  },
  {
    type: 'search',
    regex: /<search(?:\s+dir="([^"]*)")?>((?:[\s\S]*?)<\/search>|(?:\s*\/?>))/g,
    extract: m => ({ dir: (m[1] || '').trim(), keyword: (m[2] || '').trim() }),
  },
  {
    type: 'map_project',
    regex: /<map_project>(?:([\s\S]*?)<\/map_project>|(?:\s*\/?>))/g,
    extract: m => ({ dir: (m[1] || '').trim() }),
  },
  {
    type: 'update_memory',
    regex: /<update_memory>(?:([\s\S]*?)<\/update_memory>|(?:\s*\/?>))/g,
    extract: m => ({ content: (m[1] || '').trim() }),
  },
  {
    type: 'read_browser',
    regex: /<read_browser\s+url="([^"]+)"\s*\/>/g,
    extract: m => ({ url: m[1] }),
  },
  {
    type: 'lsp_check',
    regex: /<lsp_check>(?:([\s\S]*?)<\/lsp_check>|(?:\s*\/?>))/g,
    extract: m => ({ file: (m[1] || '').trim() }),
  },
  {
    type: 'build_rag',
    regex: /<build_rag>(?:([\s\S]*?)<\/build_rag>|(?:\s*\/?>))/g,
    extract: m => ({ dir: (m[1] || '').trim() }),
  },
  {
    type: 'rag_search',
    regex: /<rag_search>(?:([\s\S]*?)<\/rag_search>|(?:\s*\/?>))/g,
    extract: m => ({ query: (m[1] || '').trim() }),
  },
  {
    type: 'spawn_command',
    regex: /<spawn_command\s+id="([^"]+)">([\s\S]*?)<\/spawn_command>/g,
    extract: m => ({ id: m[1], command: m[2].trim() }),
  },
  {
    type: 'send_input',
    regex: /<send_input\s+id="([^"]+)">([\s\S]*?)<\/send_input>/g,
    extract: m => ({ id: m[1], input: m[2].trim() }),
  },
  {
    type: 'delegate_task',
    regex: /<delegate_task\s+agent="([^"]+)"(?:\s+model="([^"]*)")?\s*>([\s\S]*?)<\/delegate_task>/g,
    extract: m => ({ agent: m[1], model: m[2] || '', task: m[3].trim() }),
  },
  {
    type: 'restore_file',
    regex: /<restore_file>(?:([\s\S]*?)<\/restore_file>|(?:\s*\/?>))/g,
    extract: m => ({ file: (m[1] || '').trim() }),
  },
  {
    type: 'cargo_check',
    regex: /<cargo_check(?:\s+dir="([^"]*)")?\s*\/?>/g,
    extract: m => ({ dir: (m[1] || '').trim() }),
  },
  {
    type: 'save_file',
    regex: /<save_file>(?:([\s\S]*?)<\/save_file>|(?:\s*\/?>))/g,
    extract: m => ({ file: (m[1] || '').trim() }),
  },
  {
    type: 'task_done',
    regex: /<task_done\s*\/?>/g,
    extract: () => ({}),
  },
  {
    type: 'browser_action',
    regex: /<browser_action\s+action="([^"]+)"(?:\s+url="([^"]*)")?(?:\s+x="([^"]*)")?(?:\s+y="([^"]*)")?(?:\s+text="([^"]*)")?\s*\/?>/g,
    extract: m => ({ action: m[1], url: m[2] || '', x: m[3] || '', y: m[4] || '', text: m[5] || '' }),
  },
  {
    type: 'view_window',
    regex: /<view_window\s+title="([^"]*)"\s*\/?>/g,
    extract: m => ({ title: m[1] }),
  },
];

/** Parse ALL tools from content, sorted by position */
export function parseAllTools(content: string): ToolMatch[] {
  const tools: ToolMatch[] = [];

  // Also handle bare <list_dir> without closing tag
  if (/<list_dir>/.test(content) && !/<list_dir>[\s\S]*?<\/list_dir>/.test(content)) {
    const idx = content.indexOf('<list_dir>');
    tools.push({ type: 'list_dir', params: { dir: '.' }, raw: '<list_dir>', index: idx });
  }

  // Also handle unclosed <read_file>
  const unclosedRead = content.match(/<read_file>\s*([\w./\\]+)/);
  if (unclosedRead && !/<read_file>[\s\S]*?<\/read_file>/.test(content)) {
    const idx = content.indexOf('<read_file>');
    tools.push({ type: 'read_file', params: { file: unclosedRead[1].trim() }, raw: unclosedRead[0], index: idx });
  }

  for (const def of TOOL_DEFS) {
    // Create fresh regex for each iteration (reset lastIndex)
    const regex = new RegExp(def.regex.source, def.regex.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      // Skip if we already added a bare version at this position
      const alreadyExists = tools.some(t => t.type === def.type && Math.abs((t.index ?? 0) - match!.index) < 5);
      if (!alreadyExists) {
        tools.push({
          type: def.type,
          params: def.extract(match),
          raw: match[0],
          index: match.index,
        });
      }
    }
  }

  return tools.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
}

/** Check if model attempted tools but with bad syntax */
export function detectBrokenToolAttempts(content: string): string | null {
  const attemptedTools = content.match(/<(execute|read_file|read_lines|list_dir|search_ext|web_search|delegate_task|replace|search|save_file|append_file|delete_file|rename_file|read_outline|map_project|update_memory|read_browser|lsp_check|build_rag|rag_search|spawn_command|send_input|restore_file|cargo_check|task_done|browser_action|view_window)[^>]*>/g);
  if (attemptedTools && attemptedTools.length > 0) {
    return `[SİSTEM OTOMATİK MESAJI] - Sözdizimi (Syntax) Hatası! Yanıtında "${attemptedTools[0]}" yazarak bir araç çağırmaya çalıştın ancak Sagent bunu ayrıştıramadı. Muhtemelen gerekli XML parametrelerini eksik yazdın, içeriği yanlış kapattın veya tag formatını bozdun. Lütfen kullanmak istediğin aracın tam ve eksiksiz XML formatını kontrol ederek tekrar yaz!`;
  }

  const bareTools = content.match(/\b(read_lines|replace|read_file|list_dir|task_done|execute|delegate_task)\b/g);
  if (bareTools && bareTools.length > 0) {
    return `[SİSTEM OTOMATİK MESAJI] - Metninde "${bareTools[0]}" aracından bahsettin ancak onu geçerli bir XML tag'i olarak çalıştırmadın! Lütfen XML formatına uygun şekilde aracı tam parametreleriyle çağır!`;
  }

  return null;
}

export function extractCodeForSave(content: string, toolIndex: number = content.length): string {
  const codeBlocks = [...content.matchAll(/```[\w]*\n([\s\S]*?)```/g)];
  if (codeBlocks.length > 0) {
    const validBlocks = codeBlocks.filter(b => b.index !== undefined && b.index < toolIndex);
    if (validBlocks.length > 0) {
      return validBlocks[validBlocks.length - 1][1];
    }
    return codeBlocks[0][1];
  }
  return content.replace(/<save_file>[\s\S]*?<\/save_file>/g, '').trim();
}
