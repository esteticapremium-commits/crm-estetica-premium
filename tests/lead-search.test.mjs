import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';

const exports = {};
const source = readFileSync(new URL('../src/leadSearch.ts', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports });

const { leadSearchFilter, leadSearchMatcher, leadSearchText } = exports;
const formats = ['+39 333 000 0017', '3330000017', '0039 (333)\u200e000-0017'];

test('cerca lo stesso numero con prefisso, separatori, caratteri invisibili o cifre parziali', () => {
  for (const search of ['3330000017\u202c', '０００００１７', '+39 (333) 000.0017', '0039 333 000 0017', '393330000017', '000-0017']) {
    const matches = leadSearchMatcher(search);
    const filter = leadSearchFilter(leadSearchText(search), ['phone']);
    const serverPattern = new RegExp(filter.slice('phone.match.'.length));
    for (const phone of formats) {
      assert.equal(matches({ phone }), true, search);
      assert.equal(serverPattern.test(phone), true, search);
    }
    assert.equal(matches({ phone: '+39 333 000 0028' }), false, search);
    assert.equal(serverPattern.test('+39 333 000 0028'), false, search);
  }
});

test('mantiene lo zero dei fissi e un frammento nazionale che inizia per 39', () => {
  assert.equal(leadSearchMatcher('+39 02 000 007')({ phone: '02.000.007' }), true);
  assert.equal(leadSearchMatcher('3930000')({ phone: '393 000 0017' }), true);
  assert.equal(leadSearchMatcher('3930000')({ phone: '300 000 0017' }), false);
});

test('continua a cercare per nome ed email, anche con punteggiatura', () => {
  const lead = { name: 'Élite Centro', email: 'info+demo@example.com' };
  assert.equal(leadSearchMatcher('élite')(lead), true);
  assert.equal(leadSearchMatcher('info+demo')(lead), true);
  const filter = leadSearchFilter('Centro (Roma), "A"', ['name']);
  const pattern = JSON.parse(filter.slice('name.imatch.'.length));
  assert.equal(new RegExp(pattern, 'i').test('Estetica Centro (Roma), "A"'), true);
});
