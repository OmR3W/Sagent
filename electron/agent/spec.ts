// /spec: Kiro tarzı spec odaklı geliştirme. .sagent/specs/<ad>/ altında requirements.md → design.md → tasks.md;
// her /spec bir sonraki adımı yaptırır (aşama dosyalardan anlaşılır), görevler tasks.md'de işaretlenerek ilerler.
import fs from 'node:fs/promises';
import path from 'node:path';
import { t } from '../i18n.ts';

export const SPEC_DIR = '.sagent/specs';
const RUN_ALL = /^(all|hepsi|tümü)$/i;

/** "Kullanıcı girişi ekle" → "kullanici-girisi-ekle" (ilk 6 kelime). */
export const specSlug = (s: string) =>
  s
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 6)
    .join('-') || 'spec';

const read = (f: string) => fs.readFile(f, 'utf8').catch(() => null);

async function specs(base: string) {
  const dirs = (await fs.readdir(base, { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory());
  const mtime = async (d: string) =>
    Math.max(
      0,
      ...(await Promise.all(
        (await fs.readdir(d).catch(() => [])).map(f =>
          fs.stat(path.join(d, f)).then(
            s => s.mtimeMs,
            () => 0,
          ),
        ),
      )),
    );
  const list = await Promise.all(dirs.map(async d => ({ name: d.name, at: await mtime(path.join(base, d.name)) })));
  return list.sort((a, b) => b.at - a.at).map(s => s.name);
}

const STOP = (file: string) =>
  `When the file is written, stop: do not write the next document. Reply in the language of the user's request with a short summary and ask them to review ${file}. They can ask for changes, or run /spec again to go on to the next step.`;

/** arg: yeni özellik tarifi | [spec adı] [all] [ek istek]. Boşsa en son değişen spec sürer. */
export async function specText(root: string, arg: string): Promise<string> {
  const base = path.join(root, ...SPEC_DIR.split('/'));
  const names = await specs(base);
  const words = arg.trim().split(/\s+/).filter(Boolean);
  let name = names.find(n => n === words[0]);
  if (name) words.shift();
  const all = RUN_ALL.test(words[0] ?? '') && !!words.shift();
  let extra = words.join(' ');
  if (!name && extra && !all) {
    // yeni spec
    const slug = specSlug(extra);
    name = slug;
    for (let i = 2; names.includes(name); i++) name = `${slug}-${i}`;
  } else name ??= names[0];
  if (!name) throw new Error(t('Kullanım: /spec <özellik tarifi> yeni spec başlatır; /spec [ad] [all] mevcut olanı sürdürür.'));

  const dir = `${SPEC_DIR}/${name}`,
    abs = path.join(base, name);
  const [req, design, tasks] = await Promise.all(['requirements.md', 'design.md', 'tasks.md'].map(f => read(path.join(abs, f))));
  const head = `The user ran /spec. This is spec-driven development: the feature is planned in ${dir}/requirements.md, then ${dir}/design.md, then ${dir}/tasks.md, and only then implemented task by task.`;
  const also = (s: string) => (s ? `\nThe user also said: ${s}` : '');

  if (req === null)
    return `${head}

Step 1 of 3: write ${dir}/requirements.md for this feature: ${extra}

Read enough of the codebase first (glob, grep, read_file) to understand what exists. Then write the file with write_file in this shape:
# Requirements: <feature title>
## Introduction
<what the feature is and why, 2-4 sentences>
## Requirements
### 1. <short name>
**User story:** As a <role>, I want <capability>, so that <benefit>.
**Acceptance criteria:**
1. WHEN <trigger or condition> THEN the system SHALL <observable behavior>
2. IF <precondition> THEN the system SHALL <behavior>

Cover the normal flow, edge cases and error cases. Every criterion must be testable. Do not design or write code yet. Write the document in the language of the user's request.
${STOP(`${dir}/requirements.md`)}`;

  if (design === null)
    return `${head}

Step 2 of 3: write ${dir}/design.md from the approved requirements below.${also(extra)}

<requirements>
${req}
</requirements>

Read the code the feature touches first, so the design fits the existing architecture, conventions and libraries. Then write the file with write_file with these sections: Overview; Architecture (which existing modules change, what is new, how data and control flow); Components and interfaces (files, functions, types, with signatures); Data models; Error handling; Testing strategy (which tests prove which acceptance criteria). Keep it specific to this codebase; no code beyond signatures and short sketches. Write it in the language of the requirements.
${STOP(`${dir}/design.md`)}`;

  if (tasks === null)
    return `${head}

Step 3 of 3: write ${dir}/tasks.md, the implementation plan, from the requirements and design below.${also(extra)}

<requirements>
${req}
</requirements>
<design>
${design}
</design>

Write the file with write_file as a numbered checklist:
- [ ] 1. <one small, concrete coding step>
  - <what to change, which files>
  - _Requirements: 1.1, 2.3_

Rules: each task is a coding step an agent can finish and verify in one go (write or change code, write or run tests); no deployment, user testing or other non-coding work. Order them so each builds on the previous ones and the code works after every task; put tests next to the code they test. Every acceptance criterion must be covered by some task. Write it in the language of the requirements.
${STOP(`${dir}/tasks.md`)}`;

  const open = [...tasks.matchAll(/^[ \t]*- \[ \] (.+)$/gm)].map(m => m[1].trim());
  if (!open.length)
    return `${head}

Every task in ${dir}/tasks.md is checked.${also(extra)} Verify the feature against the acceptance criteria in ${dir}/requirements.md: run the tests and checks this project uses, and read the code where no test covers a criterion. Fix what is missing. Then reply in the language of the spec with a short report: what was built and which criteria are verified.`;

  const docs = `Read ${dir}/requirements.md and ${dir}/design.md first; follow the design, and if the code shows it is wrong, say so instead of silently diverging.`;
  const tick = `When a task is done and verified (its tests pass, the project still builds), change its "- [ ]" to "- [x]" in ${dir}/tasks.md with edit_file.`;
  return all
    ? `${head}

Implement the remaining tasks in ${dir}/tasks.md in order, starting with: ${open[0]}${also(extra)}
${docs}
${tick} Then go on to the next one. If a task is blocked or needs a decision from the user, stop there and explain. At the end, reply in the language of the spec with what was done and what is left.`
    : `${head}

Implement only this task from ${dir}/tasks.md: ${open[0]}${also(extra)}
${docs}
${tick} Do not start the next task. Reply in the language of the spec with a short summary of what changed and how it was verified; the user runs /spec again for the next task, or /spec ${name} all for the rest (${open.length - 1} left after this one).`;
}
