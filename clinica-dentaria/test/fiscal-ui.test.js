'use strict';
// prazo de envio do SAF-T mostrado no ecrã Faturação › SAF-T
const test = require('node:test');
const assert = require('node:assert/strict');
const { saftPrazo } = require('../public/js/fiscal.js');

test('saftPrazo: dia 5 do mês seguinte, dias que faltam ou que passaram', () => {
  assert.deepEqual(saftPrazo(2026, 11, new Date(2026, 11, 1, 9)), { dia: 5, mes: 12, ano: 2026, dias: 4, fechado: true });
  assert.equal(saftPrazo(2026, 11, new Date(2026, 11, 5, 23, 59)).dias, 0);
  assert.equal(saftPrazo(2026, 11, new Date(2026, 11, 14)).dias, -9);
  // dezembro envia-se em janeiro do ano seguinte; mês ainda a decorrer não está fechado
  assert.deepEqual(saftPrazo(2026, 12, new Date(2026, 11, 14)), { dia: 5, mes: 1, ano: 2027, dias: 22, fechado: false });
  // mudança de hora (março/outubro) não desloca a contagem
  assert.equal(saftPrazo(2026, 3, new Date(2026, 2, 28, 12)).dias, 8);
});
