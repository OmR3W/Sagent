// Çalıştır: node src/services/toolParser.check.ts
import { parseAllTools } from './toolParser.ts';

const types = (s: string) => parseAllTools(s).map(t => t.type).join(',');
function eq(actual: string, expected: string, name: string) {
  if (actual !== expected) throw new Error(`${name}: beklenen "${expected}", gelen "${actual}"`);
}

// replace gövdesindeki tag'ler çalışmamalı
eq(types(`<replace file="a.ts">
<search_block>
x
</search_block>
<replace_block>
<execute>git push</execute>
<delete_file>b.ts</delete_file>
</replace_block>
</replace>`), 'replace', 'replace gövdesi');

// save_file'a giden kod bloğundaki tag'ler çalışmamalı
eq(types('```md\nörnek: <execute>rm -rf x</execute>\n```\n<save_file>README.md</save_file>'), 'save_file', 'save_file bloğu');

// append gövdesi
eq(types('<append_file file="a.md"><read_file>x</read_file></append_file>'), 'append_file', 'append gövdesi');

// ```xml ile sarılmış normal çağrılar çalışmaya devam etmeli
eq(types('```xml\n<read_file>a.ts</read_file>\n```'), 'read_file', 'xml sarmalı');
eq(types('```xml\n<replace file="a.ts">\n<search_block>\na\n</search_block>\n<replace_block>\nb\n</replace_block>\n</replace>\n```'), 'replace', 'xml sarmalı replace');

// sıra korunur
eq(types('<read_file>a</read_file>\n```ts\nx\n```\n<save_file>b.ts</save_file>\n<execute>npm test</execute>'), 'read_file,save_file,execute', 'sıra');

console.log('toolParser: tamam');
