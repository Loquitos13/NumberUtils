'use strict';
// prazo de envio do SAF-T mostrado no ecrã Faturação › SAF-T
const test = require('node:test');
const assert = require('node:assert/strict');
const { saftPrazo, seriesAnoNovo } = require('../public/js/fiscal.js');

test('saftPrazo: dia 5 do mês seguinte, dias que faltam ou que passaram', () => {
  assert.deepEqual(saftPrazo(2026, 11, new Date(2026, 11, 1, 9)), { dia: 5, mes: 12, ano: 2026, dias: 4, fechado: true });
  assert.equal(saftPrazo(2026, 11, new Date(2026, 11, 5, 23, 59)).dias, 0);
  assert.equal(saftPrazo(2026, 11, new Date(2026, 11, 14)).dias, -9);
  // dezembro envia-se em janeiro do ano seguinte; mês ainda a decorrer não está fechado
  assert.deepEqual(saftPrazo(2026, 12, new Date(2026, 11, 14)), { dia: 5, mes: 1, ano: 2027, dias: 22, fechado: false });
  // mudança de hora (março/outubro) não desloca a contagem
  assert.equal(saftPrazo(2026, 3, new Date(2026, 2, 28, 12)).dias, 8);
});

test('seriesAnoNovo: avisa a partir de 1 de dezembro (séries do ano seguinte) e em janeiro enquanto só houver as do ano anterior', () => {
  const s = (tipo_doc, identificador, extra = {}) => ({ tipo_doc, identificador, estado: 'A', ambiente: 'producao', tipo_serie: 'N', codigo_validacao: 'BCDFGHJK', ...extra });
  const de2026 = [s('FT', '2026'), s('FR', '2026'), s('FT', 'F2026', { tipo_serie: 'F' })];
  assert.equal(seriesAnoNovo(de2026, new Date(2026, 10, 30)), null, 'até 30 de novembro não avisa');
  assert.deepEqual(seriesAnoNovo(de2026, new Date(2026, 11, 1)), { ano: 2027, atrasado: false, tipos: ['FT', 'FR', 'FT (formação)'] });
  // criada a de 2027 para um tipo (mesmo ainda sem código: essa já aparece como "Falta o código"), deixa de faltar esse
  assert.deepEqual(seriesAnoNovo([...de2026, s('FT', '2027', { codigo_validacao: null })], new Date(2026, 11, 14)).tipos, ['FR', 'FT (formação)']);
  // janeiro sem séries novas: continua a avisar, agora como atraso
  assert.deepEqual(seriesAnoNovo(de2026, new Date(2027, 0, 2)), { ano: 2027, atrasado: true, tipos: ['FT', 'FR', 'FT (formação)'] });
  assert.equal(seriesAnoNovo([s('FT', '2027'), s('FR', '2027'), s('FT', 'F2027', { tipo_serie: 'F' })], new Date(2027, 0, 2)), null);
  // fechadas, de preparação e identificadores sem ano não contam
  assert.equal(seriesAnoNovo([s('FT', '2026', { estado: 'F' }), s('FR', 'P2026', { ambiente: 'preparacao' }), s('NC', 'A')], new Date(2026, 11, 14)), null);
  assert.equal(seriesAnoNovo(undefined, new Date(2026, 11, 14)), null);
});
