'use strict';
// Passa os dados de uma instalação antiga (SQLite: data/clinica.db) para o Postgres.
//   node scripts/migrar-sqlite.js data/clinica.db                    → Postgres embutido, na mesma pasta do ficheiro (data/pg)
//   DATABASE_URL=postgres://… node scripts/migrar-sqlite.js data/clinica.db   → um servidor Postgres (Neon)
// Com o servidor da aplicação PARADO. Copia todas as tabelas dentro de uma transação (ou fica tudo ou não fica nada), acerta os
// contadores dos ids e confere as contagens. O destino tem de estar por estrear (sem pacientes nem documentos); --substituir apaga o que lá houver.
// O ficheiro SQLite não é alterado: fica como cópia de segurança.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite'); // só aqui: a aplicação já não usa SQLite

const args = process.argv.slice(2), substituir = args.includes('--substituir'), ficheiro = args.find(a => !a.startsWith('--'));
if (!ficheiro || !fs.existsSync(ficheiro)) { console.error('Uso: node scripts/migrar-sqlite.js <caminho/clinica.db> [--substituir]'); process.exit(2); }
if (!process.env.DATABASE_URL && !process.env.DATA_DIR) process.env.DATA_DIR = path.dirname(path.resolve(ficheiro));
delete process.env.DEMO; // o destino não leva dados de demonstração
process.env.ADMIN_PASSWORD ||= 'provisória-até-à-cópia'; // o administrador criado no destino é substituído pelos utilizadores da base antiga

const origem = new DatabaseSync(ficheiro, { readOnly: true });
const D = require('../db');
const LOTE = 200;
const conta = (bd, t) => Number(bd.get(`SELECT COUNT(*) n FROM ${t}`).n);
const sqlite = { get: sql => origem.prepare(sql).get(), all: sql => origem.prepare(sql).all() };

try {
  const tOrigem = new Set(sqlite.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map(r => r.name));
  if (!tOrigem.has('pacientes') || !tOrigem.has('config')) throw new Error(`${ficheiro} não parece uma base de dados desta aplicação`);
  const tabelas = D.tabelas(); // pela ordem de criação: respeita as chaves estrangeiras
  if (!substituir && (conta(D, 'pacientes') || conta(D, 'documentos'))) throw new Error('O destino já tem pacientes ou documentos. Para os apagar e pôr no lugar os da base antiga: --substituir');
  const resumo = [], avisos = [];
  for (const t of tOrigem) if (!tabelas.includes(t)) avisos.push(`tabela ${t} (${conta(sqlite, t)} linhas) já não existe: não foi copiada`);

  D.tx(() => {
    D.db.exec(`TRUNCATE ${tabelas.join(', ')} RESTART IDENTITY CASCADE`);
    // as linhas de documentos já emitidos só entram com o trigger de imutabilidade desligado (volta a ligar-se antes do fim da transação)
    D.db.exec('ALTER TABLE documento_linhas DISABLE TRIGGER fiscal_lin_ins');
    for (const t of tabelas.filter(t => tOrigem.has(t))) {
      const cc = D.colunas(t), nomes = new Set(cc.map(c => c.name));
      const cols = sqlite.all(`PRAGMA table_info(${t})`).map(c => c.name).filter(c => nomes.has(c) || void avisos.push(`coluna ${t}.${c} já não existe: não foi copiada`));
      const ins = n => `INSERT INTO ${t} (${cols.join(',')}) VALUES ${Array(n).fill('(' + cols.map(() => '?').join(',') + ')').join(',')}`;
      let lote = [], n = 0;
      const despejar = () => {
        if (!lote.length) return;
        try { D.run(ins(lote.length), ...lote.flatMap(l => cols.map(c => l[c] ?? null))); }
        catch (e) { // o SQLite aceitava qualquer valor em qualquer coluna; o Postgres não: diz-se qual é a linha
          for (const l of lote) try { D.run(ins(1), ...cols.map(c => l[c] ?? null)); } catch (e1) { throw new Error(`${t}: a linha ${JSON.stringify(l).slice(0, 300)} não cabe no Postgres (${e1.message})`); }
          throw e;
        }
        n += lote.length; lote = [];
      };
      let ordem = ''; try { origem.prepare(`SELECT rowid FROM ${t} LIMIT 1`).get(); ordem = ' ORDER BY rowid'; } catch { /* tabela sem rowid */ }
      for (const l of origem.prepare(`SELECT ${cols.join(',')} FROM ${t}${ordem}`).iterate()) { lote.push(l); if (lote.length === LOTE) despejar(); }
      despejar();
      for (const { name: c } of cc.filter(c => c.identidade && nomes.has(c.name) && cols.includes(c.name))) D.get(`SELECT setval(pg_get_serial_sequence('${t}','${c}'), COALESCE((SELECT MAX(${c}) FROM ${t}), 0) + 1, false)`);
      resumo.push([t, conta(sqlite, t), conta(D, t)]);
    }
    D.db.exec('ALTER TABLE documento_linhas ENABLE TRIGGER fiscal_lin_ins');
    const mal = resumo.filter(([, a, b]) => a !== b);
    if (mal.length) throw new Error('As contagens não batem certo: ' + mal.map(([t, a, b]) => `${t} ${a} → ${b}`).join(', '));
    // somas de controlo dos valores (os REAL do SQLite têm de chegar iguais ao DOUBLE PRECISION do Postgres)
    for (const [t, c] of [['documentos', 'total'], ['pagamentos', 'valor'], ['documento_linhas', 'total']]) {
      const a = sqlite.get(`SELECT COALESCE(SUM(${c}),0) s FROM ${t}`).s, b = D.get(`SELECT COALESCE(SUM(${c}),0) s FROM ${t}`).s;
      if (Math.abs(a - b) > 1e-6) throw new Error(`A soma de ${t}.${c} não bate certo: ${a} → ${b}`);
    }
    // sem a marca da versão, o primeiro arranque da aplicação corre as migrações sobre os dados antigos (colunas novas, regras novas)
    D.run("DELETE FROM config WHERE chave='esquema_versao'");
  });

  // Os ficheiros da pasta de dados antiga vivem agora na base de dados (tabela ficheiros): a chave de assinatura das faturas, o logótipo e os
  // anexos dos pacientes. Os originais ficam onde estão. (No alojamento, um anexo acima de 4 MB fica guardado mas não se consegue descarregar.)
  const pasta = path.dirname(path.resolve(ficheiro)), ler = f => { try { return fs.readFileSync(path.join(pasta, f)); } catch { return null; } };
  let nFich = 0;
  const passar = (de, para, mime) => { const d = !D.lerFicheiro(para) && ler(de); if (d) { D.gravarFicheiro(para, d, mime); nFich++; } };
  passar('fiscal/chave-privada.pem', 'fiscal/chave-privada.pem', 'application/x-pem-file');
  passar('logo.png', 'logo.png', 'image/png');
  for (const a of D.all('SELECT ficheiro, mime FROM anexos ORDER BY id')) if (!/(^|[\\/])\.\.([\\/]|$)/.test(a.ficheiro)) passar(path.join('anexos', a.ficheiro), 'anexos/' + a.ficheiro, a.mime);
  if (D.get('SELECT 1 FROM documentos WHERE hash IS NOT NULL LIMIT 1') && !D.lerFicheiro('fiscal/chave-privada.pem')) avisos.push('há documentos assinados mas não encontrei fiscal/chave-privada.pem ao lado do ficheiro SQLite: sem essa chave não se emitem mais documentos');

  const w = Math.max(...resumo.map(r => r[0].length));
  console.log(`\n${'tabela'.padEnd(w)}   SQLite  Postgres`);
  for (const [t, a, b] of resumo) console.log(`${t.padEnd(w)}  ${String(a).padStart(7)}  ${String(b).padStart(8)}`);
  for (const a of avisos) console.log('aviso: ' + a);
  console.log(`\nCopiadas ${resumo.reduce((s, r) => s + r[2], 0)} linhas de ${resumo.length} tabelas para ${process.env.DATABASE_URL ? 'o servidor Postgres de DATABASE_URL' : D.DB_FILE}.`);
  console.log(`O ficheiro SQLite ficou como estava. Passaram também ${nFich} ficheiro(s) da pasta de dados (chave fiscal, logótipo, anexos) para a base de dados.\n`);
} catch (e) { console.error('\nMigração cancelada (nada foi alterado no destino): ' + e.message + '\n'); process.exitCode = 1; }
finally { origem.close(); D.db.close(); }
