// Çalıştır: node electron/shell.check.ts
import { splitLeadingCd, andToPowerShell } from './shell.ts';

function eq(actual: unknown, expected: unknown, name: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${name}: beklenen ${JSON.stringify(expected)}, gelen ${JSON.stringify(actual)}`);
  }
}

eq(splitLeadingCd('cd src && npm test'), { cd: 'src', rest: 'npm test' }, 'cd && komut');
eq(splitLeadingCd('cd "My Dir"; ls'), { cd: 'My Dir', rest: 'ls' }, 'tırnaklı cd');
eq(splitLeadingCd('cd..'), { cd: '..', rest: '' }, 'cd..');
eq(splitLeadingCd('cdk deploy'), { cd: null, rest: 'cdk deploy' }, 'cdk cd değildir');
eq(splitLeadingCd('npm test; cd x'), { cd: null, rest: 'npm test; cd x' }, 'aradaki cd kalıcı değil');

eq(andToPowerShell('npm test'), 'npm test', 'tek komut');
eq(andToPowerShell('a && b && c'), 'a; if ($?) { b; if ($?) { c } }', 'zincir');
eq(andToPowerShell('a; b'), 'a; b', '; aynen kalır');

console.log('shell: tamam');
