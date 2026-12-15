'use strict';
// Entrada na Vercel: uma função serverless que recebe todos os pedidos (vercel.json) e os entrega à aplicação.
// Não há listen nem temporizadores: quem acorda os lembretes e as tarefas diárias são os crons de vercel.json.
module.exports = require('../server').handler;
