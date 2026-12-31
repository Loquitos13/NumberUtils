'use strict';
// Regras por linha (Row Level Security) do Postgres: uma segunda fechadura, na própria base de dados, por baixo das regras da aplicação.
// - RLS ligado em TODAS as tabelas e nada concedido a PUBLIC: qualquer outro utilizador da base de dados (uma ligação só de leitura, a API de dados do
//   fornecedor) não vê uma única linha. A aplicação liga-se como dona das tabelas, a quem as regras não se aplicam.
// - Por isso, os pedidos de leitura de um médico e da Área do paciente correm com o papel `clinica_restrita` (db.js: restringir), que só lê, e
//   nas tabelas com paciente_id só as linhas dos pacientes desse médico, ou da conta e dos dependentes. Um filtro esquecido no código não mostra nada a mais.
// - As escritas continuam a passar pelas regras da aplicação (exigirPaciente): precisam de ver o que o médico não vê (numeração, conflitos de horário).
const PAPEL = 'clinica_restrita';
// têm paciente_id mas a leitura cruza pacientes por natureza: ocupação da agenda, vagas livres, atribuições (a própria regra lê esta) e tarefas da
// equipa (o texto de uma tarefa dada ao médico vê-se sempre; o nome do paciente é que não: rececao.js tapar)
const ABERTAS = ['marcacoes', 'pacientes_medicos', 'tarefas'];

// linhas sem paciente (um pagamento avulso, uma fatura a uma entidade) não são de ninguém e leem-se, senão as somas saíam erradas; nestas não: são contactos de outras pessoas
const SEM_NULOS = ['contactos', 'interacoes', 'sms_historico'];

// corre dentro da transação das migrações; idempotente. → null se ficou ativo, ou o motivo por que não ficou
function instalar(D) {
  const tabelas = D.all("SELECT tablename t FROM pg_tables WHERE schemaname='public' ORDER BY 1").map(r => r.t);
  const comPaciente = new Set(D.all("SELECT table_name t FROM information_schema.columns WHERE table_schema='public' AND column_name='paciente_id'").map(r => r.t));
  D.db.exec(tabelas.map(t => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY; REVOKE ALL ON ${t} FROM PUBLIC`).join(';\n'));
  try {
    D.db.exec(`DO $f$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${PAPEL}') THEN
          BEGIN CREATE ROLE ${PAPEL} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        END IF;
        IF NOT pg_has_role(current_user, '${PAPEL}', 'MEMBER') OR current_setting('server_version_num')::int >= 160000 THEN
          BEGIN
            IF current_setting('server_version_num')::int >= 160000 THEN
              IF NOT pg_has_role(current_user, '${PAPEL}', 'SET') THEN EXECUTE format('GRANT ${PAPEL} TO %I WITH SET TRUE', current_user); END IF;
            ELSE EXECUTE format('GRANT ${PAPEL} TO %I', current_user); END IF;
          END;
        END IF;
      END $f$;
      GRANT USAGE ON SCHEMA public TO ${PAPEL}; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${PAPEL};
      REVOKE SELECT ON sessions, portal_sessoes FROM ${PAPEL}`);
    const meus = c => `${c} = ANY (string_to_array(NULLIF(current_setting('clinica.pacientes', true), ''), ',')::int[])
      OR ${c} IN (SELECT pm.paciente_id FROM pacientes_medicos pm WHERE pm.medico_id = NULLIF(current_setting('clinica.medico', true), '')::int)`;
    D.db.exec(tabelas.map(t => `DROP POLICY IF EXISTS clinica_leitura ON ${t};
      CREATE POLICY clinica_leitura ON ${t} FOR SELECT TO ${PAPEL} USING (${t === 'pacientes' ? meus('id') : comPaciente.has(t) && !ABERTAS.includes(t) ? `${SEM_NULOS.includes(t) ? '' : 'paciente_id IS NULL OR '}${meus('paciente_id')}` : 'true'})`).join(';\n'));
    D.get(`SELECT set_config('role', '${PAPEL}', true)`); D.get("SELECT set_config('role', 'none', true)"); // prova: consegue-se mesmo mudar de papel
    return null;
  } catch (e) { return e.message; }
}
module.exports = { PAPEL, ABERTAS, instalar };
