/* =====================================================================
   PORTAL ROMSEG – Gestão Integrada de SST
   SERVIDOR ("porteiro"): só recebe pedidos do app, confere login e
   perfil e grava/lê a planilha. As telas ficam no GitHub Pages.

   Instalação (uma vez, na conta portalromseg@gmail.com):
   1. script.google.com › Novo projeto › cole este arquivo em Código.gs
   2. Escolha a função "instalar" e clique em Executar (autorize)
   3. Veja a senha provisória do administrador em "Registro de execução"
   4. Implantar › Nova implantação › App da Web
        Executar como: Eu   |   Quem pode acessar: Qualquer pessoa
   5. Copie a URL /exec e informe no app (Configurar servidor)
   ===================================================================== */

const VERSAO_API = 47;   // aumenta a cada mudança no servidor; o app avisa se estiver desatualizado
const ADMIN_INICIAL = 'portalromseg@gmail.com';
const DIAS_SESSAO = 30;              // sem usar por 30 dias, precisa entrar de novo; cada uso renova
const TENTATIVAS = 5, MIN_BLOQUEIO = 15;   // senha errada: 5 tentativas e o usuário fica 15 minutos bloqueado
const BACKUPS = 30;                  // cópias diárias guardadas; além delas, fica a primeira de cada mês por 12 meses

const ABAS = {
  Usuarios: ['id', 'nome', 'login', 'perfil', 'ativo', 'salt', 'hash', 'atualizado', 'atualizadoPor', 'email', 'empresas', 'assinatura'],
  Sessoes: ['token', 'usuario', 'criado', 'expira'],
  Empresas: ['id', 'codigo', 'razao', 'fantasia', 'cnpj', 'cpf', 'cnae', 'atividade', 'grau', 'fone', 'celular', 'email',
    'cep', 'logradouro', 'numero', 'bairro', 'cidade', 'uf', 'matriz', 'situacao', 'ativo', 'atualizado', 'atualizadoPor',
    'periodicidade', 'tecnicoResp', 'contrato', 'localVisita', 'histVisitas', 'tipoCliente', 'regraVisita', 'juntoVisita'],
  Registros: ['id', 'empresa', 'modulo', 'data', 'json', 'criado', 'criadoPor', 'atualizado', 'atualizadoPor', 'excluido', 'criadoPorId'],
  Midias: ['chave', 'arquivo', 'registro', 'mime', 'criado', 'criadoPor', 'copia'],
  Psico: ['id', 'tarefa', 'funcao', 'tempo', 'resp', 'coment'],   // respostas do questionário psicossocial: sem nome, data ou aparelho de quem respondeu
  Mensagens: ['id', 'de', 'para', 'texto', 'quando', 'lida', 'atualizado', 'anexo'],   // conversas entre duas pessoas da equipe
  Config: ['chave', 'valor'],
  Log: ['quando', 'usuario', 'acao', 'detalhe']
};
/* Documentos do controle de validades: prazo em meses (0 = indeterminada) */
const DOCS_PADRAO = [
  ['PGR - Programa de Gerenciamento de Risco', 24], ['PCMSO - Programa de Controle Médico Ocupacional', 12],
  ['LTCAT - Laudo Técnico das Condições do Ambiente de Trabalho', 0], ['Laudo de Periculosidade', 12], ['Laudo de Insalubridade', 0],
  ['AET - Análise Ergonômica do Trabalho', 0], ['Laudo de Ruído Ambiental', 0], ['AVCB - Auto de Vistoria do Corpo de Bombeiros', 12],
  ['CIPA - Comissão Interna de Prevenção de Acidentes e Assédio', 12], ['Brigada de Incêndio', 12]
].map(d => ({ nome: d[0], meses: d[1] }));
/* limites do relatório de indicadores: taxas de frequência (com e sem afastamento), gravidade e % de horas de treinamento */
const CONFIG_PADRAO = { rio_doc: '', rio_rev: '0', visitas_inicio: '', ind_limites: '{"caf":0.9,"saf":1.9,"grav":38,"trei":1.5}', validade_docs: JSON.stringify(DOCS_PADRAO) };

const PERFIS = ['Administrador', 'Técnico', 'Secretária', 'Cliente'];
/* O que cada perfil pode fazer. Vamos ajustando aos poucos.
   editar: true = qualquer registro | 'proprios' = só os que ele criou
   interno: controle de validades da própria Romseg (ASO, equipamentos, contratos, treinamentos); os técnicos nem recebem esses dados
   trei: treinamentos (turmas, participantes, validades); os técnicos ('ver') só consultam as turmas, mas dentro da empresa alteram matriz, funcionários e validades
   tar: 'psico' = a secretária acompanha os processos, conclui as etapas em que é a responsável, comenta, anexa e recebe só as pendências ligadas a tarefas
   tar: processos por etapas (PGR e os tipos criados pelo administrador), com o formulário de campo e o que o cliente responde pelo link
   sol: pede visita, treinamento, PGR ou medição; quem aloca no cronograma (ou recusa) é o administrador
   pend: pendências deixadas nos clientes (administrador e técnicos; a secretária não recebe)
   Cliente: pessoa da empresa atendida. Só enxerga a(s) empresa(s) dela e só lança os dados mensais de indicadores.
   agenda (cronograma): true = monta e altera tudo | 'atribuidas' = só confirma as visitas dela | 'ver' = só consulta */
const PERM = {
  'Administrador': { lancar: true, editar: true, excluir: true, admin: true, agenda: true, interno: true, pend: true, sol: true, tar: true, trei: true },
  'Técnico': { lancar: true, editar: 'proprios', excluir: false, admin: false, agenda: 'atribuidas', pend: true, sol: true, tar: true, trei: 'ver' },
  'Secretária': { lancar: true, editar: 'proprios', excluir: false, admin: false, agenda: 'ver', interno: true, sol: true, tar: 'psico', trei: true },
  'Cliente': { lancar: false, editar: false, excluir: false, admin: false, agenda: false, cliente: true }
};
const MODULOS = ['rio', 'riorasc', 'cipa', 'auditoria', 'validade', 'plano', 'treinamento', 'agenda', 'inspecao', 'indicador', 'interno', 'pendencia', 'solicitacao', 'tarefa', 'pgrcampo', 'pgrcliente', 'pgrentrev', 'servico', 'comportamental', 'extintor', 'funcionarios', 'dds', 'campanha', 'semana'];
/* módulos que só vão para quem tem a permissão indicada */
const RESTRITOS = { treinamento: 'trei', interno: 'interno', pendencia: 'pend', solicitacao: 'sol', tarefa: 'tar', pgrcampo: 'tar', pgrcliente: 'tar', pgrentrev: 'tar' };
/* RIO começado e ainda não salvo (riorasc): só quem começou e o administrador recebem */
const veRasc_ = (u, r) => r.modulo !== 'riorasc' || r.criadoPorId === u.id || PERM[u.perfil].admin === true;
/* cronograma do mês ainda não liberado (dados.rasc) */
const rascAgenda_ = d => { if (typeof d === 'string') { if (d.indexOf('"rasc":true') < 0) return false; try { d = JSON.parse(d); } catch (e) { return false; } } return !!(d && d.rasc === true); };
const secAgenda_ = d => { if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { return false; } } return !!(d && d.sec === true); };
/* quem pode receber/alterar cada registro restrito; a secretária só alcança pendência ligada a tarefa */
function podeVer_(u, modulo, dados) {
  if (modulo === 'semana') return PERM[u.perfil].agenda === true || PERM[u.perfil].agenda === 'ver';   // validação da semana: administrador e secretária
  if (modulo === 'agenda' && PERM[u.perfil].agenda !== true && rascAgenda_(dados)) return PERM[u.perfil].agenda === 'ver' && secAgenda_(dados);   // visita em rascunho: só o administrador; a secretária, depois que ele envia a semana para ela validar
  const p = PERM[u.perfil]; if (!RESTRITOS[modulo] || p[RESTRITOS[modulo]]) return true;
  if (modulo !== 'pendencia' || !p.tar) return false;
  if (typeof dados === 'string') { try { dados = JSON.parse(dados || '{}'); } catch (e) { return false; } }
  return !!(dados && dados.tarefa);
}
const TAREFAS = { pgr: ['visita', 'formcli', 'psico', 'elab', 'aprov'] };
/* etapas de um processo: vêm gravadas no próprio processo (dados.modelo); o PGR que nunca foi editado usa as etapas padrão */
const etapasProc_ = d => (d.tipo === 'pgr' && d.modelo && Array.isArray(d.modelo.etapas)) ? d.modelo.etapas.map(x => String((x || {}).k)) : TAREFAS[d.tipo] ? ((d.etapas || {}).solic ? ['solic'] : []).concat(TAREFAS[d.tipo]) : (d.tipo === 'mod' && d.modelo && Array.isArray(d.modelo.etapas) ? d.modelo.etapas.map(x => String((x || {}).k)) : null);
/* quem cria e edita processos: o administrador e a secretária */
const gereProc_ = u => PERM[u.perfil].admin || PERM[u.perfil].tar === 'psico';
/* responsável por uma etapa. Processo antigo, sem o campo: o técnico; no questionário, a secretária; na aprovação, o administrador */
const respEtapa_ = (d, k, u) => { const q = ((d.etapas || {})[k] || {}).resp; return q ? q === u.id : k === 'psico' ? PERM[u.perfil].tar === 'psico' : k === 'aprov' || k === 'solic' ? false : d.tecnico === u.id; };
const respNoProc_ = (todos, id, ks, u) => { const t = todos.find(x => x.id === String(id) && x.modulo === 'tarefa' && x.excluido !== 'Sim'); try { const d = JSON.parse(t.json); return ks.some(k => respEtapa_(d, k, u)); } catch (e) { return false; } };

/* ===================== INSTALAÇÃO ===================== */
function instalar() {
  const p = PropertiesService.getScriptProperties();
  let id = p.getProperty('DB');
  if (!id) {
    const ss = SpreadsheetApp.create('Portal ROMSEG – Banco de dados');
    id = ss.getId(); p.setProperty('DB', id);
  }
  Object.keys(ABAS).forEach(aba_);
  organizarDrive();
  const padrao = db_().getSheetByName('Página1') || db_().getSheetByName('Sheet1');
  if (padrao && db_().getSheets().length > 1) db_().deleteSheet(padrao);
  if (!rows_('Usuarios').length) {
    const senha = Utilities.getUuid().slice(0, 8);
    const salt = Utilities.getUuid();
    append_('Usuarios', { id: Utilities.getUuid(), nome: 'Administrador', login: 'admin', email: ADMIN_INICIAL, perfil: 'Administrador', ativo: 'Sim',
      salt: salt, hash: hash_(senha, salt), atualizado: agora_(), atualizadoPor: 'instalação' });
    Logger.log('USUÁRIO: admin   SENHA PROVISÓRIA: ' + senha + '   (troque no primeiro acesso)');
  }
  Logger.log('Planilha do banco: ' + db_().getUrl());
}

/* Use se esquecer a senha do administrador: gera uma nova e mostra no registro de execução */
function redefinirSenhaAdmin() {
  const u = rows_('Usuarios').find(x => x.email === ADMIN_INICIAL || x.login === ADMIN_INICIAL || x.login === 'admin');
  if (!u) throw Error('Administrador inicial não encontrado.');
  const senha = Utilities.getUuid().slice(0, 8);
  u.salt = Utilities.getUuid(); u.hash = hash_(senha, u.salt); u.ativo = 'Sim'; u.atualizado = agora_();
  write_('Usuarios', u._row, u);
  Logger.log('USUÁRIO: ' + u.login + '   NOVA SENHA PROVISÓRIA: ' + senha);
}

/* LIMPEZA DOS TESTES – execute uma vez pelo editor, antes de começar o uso oficial.
   Apaga os lançamentos (RIO, CIPA, inspeções, auditorias, validades, plano de ação e dados mensais) e as fotos deles.
   MANTÉM: usuários e assinaturas, empresas, cronograma/visitas, controle interno da Romseg e configurações.
   Antes de apagar, guarda uma cópia da planilha e as fotos numa pasta "Backup antes da limpeza" no Drive. */
function limparLancamentosDeTeste() {
  lock_(() => {
    const p = PropertiesService.getScriptProperties(), quando = agora_();
    const regs = rows_('Registros'), mids = rows_('Midias');
    const fica = regs.filter(r => r.modulo === 'agenda' || r.modulo === 'semana' || r.modulo === 'servico' || r.modulo === 'interno' || ((r.modulo === 'treinamento' || r.modulo === 'tarefa') && r.empresa === '*')), ficaM = mids.filter(m => /^(assinatura|contrato)/.test(m.registro));
    // 1. cópia de segurança: se falhar aqui, nada é apagado
    const pasta = pastaRaiz_().createFolder('Backup antes da limpeza ' + quando.slice(0, 16).replace('T', ' ').replace(':', 'h'));
    const copia = db_().copy('Portal ROMSEG – Banco de dados (backup ' + quando.slice(0, 10) + ')');
    DriveApp.getFileById(copia.getId()).moveTo(pasta);
    // 2. planilha: ficam só o cronograma e as assinaturas
    regravar_('Registros', fica);
    regravar_('Midias', ficaM);
    regravar_('Psico', []); Object.keys(p.getProperties()).filter(k => k.indexOf('PSI_') === 0).forEach(k => p.deleteProperty(k));
    // 3. as fotos dos testes vão para a pasta do backup; as próximas começam numa pasta nova
    if (p.getProperty('PASTA_MIDIAS')) { pastaMidias_().moveTo(pasta); p.deleteProperty('PASTA_MIDIAS'); }
    // 4. avisa os aparelhos para apagarem a cópia local
    p.setProperty('LIMPEZA', quando);
    log_(null, 'limpeza dos testes', (regs.length - fica.length) + ' lançamentos apagados');
    Logger.log('PRONTO. Apagados: ' + (regs.length - fica.length) + ' lançamentos e ' + (mids.length - ficaM.length) + ' fotos/arquivos.');
    Logger.log('Mantidos: ' + fica.length + ' itens do cronograma, do controle interno e dos cadastros de cursos e instrutores, ' + rows_('Usuarios').length + ' usuários e ' + rows_('Empresas').length + ' empresas.');
    Logger.log('Backup: ' + pasta.getUrl());
  });
}
/* deixa na aba só as linhas da lista (grava primeiro, depois remove as que sobram) */
function regravar_(n, lista) {
  const sh = aba_(n), ult = sh.getLastRow();
  if (lista.length) sh.getRange(2, 1, lista.length, ABAS[n].length).setValues(lista.map(o => arr_(n, o)));
  const sobra = ult - 1 - lista.length;
  if (sobra > 0) sh.getRange(lista.length + 2, 1, sobra, ABAS[n].length).clearContent();
}

/* ===================== PLANILHA ===================== */
function db_() {
  const id = PropertiesService.getScriptProperties().getProperty('DB');
  if (!id) throw Error('Servidor não instalado. Execute a função instalar.');
  return SpreadsheetApp.openById(id);
}
function aba_(n) {
  const ss = db_(); let sh = ss.getSheetByName(n);
  if (!sh) {
    sh = ss.insertSheet(n);
    sh.getRange(1, 1, 1, ABAS[n].length).setValues([ABAS[n]]).setFontWeight('bold').setBackground('#245b43').setFontColor('#fff');
    sh.setFrozenRows(1);
    sh.getRange('A:Z').setNumberFormat('@');
  } else if (sh.getLastColumn() < ABAS[n].length) {
    // atualização de versão: acrescenta as colunas novas no cabeçalho
    const n0 = sh.getMaxColumns(); if (n0 < ABAS[n].length) { sh.insertColumnsAfter(n0, ABAS[n].length - n0); sh.getRange(1, n0 + 1, sh.getMaxRows(), ABAS[n].length - n0).setNumberFormat('@'); }
    sh.getRange(1, 1, 1, ABAS[n].length).setValues([ABAS[n]]).setFontWeight('bold').setBackground('#245b43').setFontColor('#fff');
  }
  return sh;
}
function rows_(n) {
  const sh = aba_(n), last = sh.getLastRow(); if (last < 2) return [];
  const v = sh.getRange(2, 1, last - 1, ABAS[n].length).getValues(), out = [];
  v.forEach((r, i) => { if (r[0] === '') return; const o = { _row: i + 2 }; ABAS[n].forEach((k, j) => o[k] = String(r[j])); out.push(o); });
  return out;
}
function cel_(v) { const s = String(v == null ? '' : v); return /^[=+@-]/.test(s) ? "'" + s : s; }
function arr_(n, o) { return ABAS[n].map(k => cel_(o[k])); }
function append_(n, o) { aba_(n).appendRow(arr_(n, o)); }
function write_(n, row, o) { aba_(n).getRange(row, 1, 1, ABAS[n].length).setValues([arr_(n, o)]); }
/* regrava várias linhas já existentes, em blocos de linhas seguidas */
function writeMany_(n, l) { const sh = aba_(n); for (let i = 0; i < l.length;) { let j = i + 1; while (j < l.length && l[j]._row === l[j - 1]._row + 1) j++; sh.getRange(l[i]._row, 1, j - i, ABAS[n].length).setValues(l.slice(i, j).map(r => arr_(n, r))); i = j; } }
function appendMany_(n, lista) {
  if (!lista.length) return;
  const sh = aba_(n), ini = sh.getLastRow() + 1;
  sh.getRange(ini, 1, lista.length, ABAS[n].length).setValues(lista.map(o => arr_(n, o)));
}
function limpa_(o, tirar) { const c = Object.assign({}, o); delete c._row; (tirar || []).forEach(k => delete c[k]); return c; }
function agora_() { return new Date().toISOString(); }
function lock_(fn) { const l = LockService.getScriptLock(); l.waitLock(30000); try { return fn(); } finally { l.releaseLock(); } }
function hash_(senha, salt) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + senha, Utilities.Charset.UTF_8));
}
function log_(u, acao, det) { try { append_('Log', { quando: agora_(), usuario: u ? u.login : '', acao: acao, detalhe: String(det || '').slice(0, 500) }); } catch (e) { } }

/* ===================== ENTRADA DA API ===================== */
function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, app: 'Portal ROMSEG', versao: VERSAO_API }))
    .setMimeType(ContentService.MimeType.JSON);
}
function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    const fn = API[req.fn];
    if (!fn) throw Error('Função inválida.');
    out = { ok: true, data: fn.apply(null, req.args || []) };
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

const API = {
  ping: () => ({ versao: VERSAO_API, agora: agora_() }),
  login: login,
  cadastrar: cadastrar,
  recusarUsuario: recusarUsuario,
  sair: sair,
  trocarSenha: trocarSenha,
  sincronizar: sincronizar,
  salvarUsuario: salvarUsuario,
  importarEmpresas: importarEmpresas,
  midias: midias,
  salvarConfig: salvarConfig,
  limparCronograma: limparCronograma, passarTeste: passarTeste, salvarAtendimentos: salvarAtendimentos,
  contratos: contratos, anexarContrato: anexarContrato, baixarContrato: baixarContrato, retirarContrato: retirarContrato,
  encerrarAcessos: encerrarAcessos,
  salvarAssinatura: salvarAssinatura, salvarAssinaturaInstrutor: salvarAssinaturaInstrutor, assinaturaInstrutor: assinaturaInstrutor, assinaturaComunicado: assinaturaComunicado, assinaturaResponsavel: assinaturaResponsavel,
  anexar: anexar,
  baixarAnexo: baixarAnexo,
  // abertas pelo link enviado ao cliente (sem login: valem só com o código do link)
  formAbrir: formAbrir,
  formSalvar: formSalvar,
  formLogo: formLogo,
  formPsico: formPsico,
  psicoAbrir: psicoAbrir,
  psicoEnviar: psicoEnviar,
  // questionário psicossocial, pelo portal
  psicoGerir: psicoGerir, psicoResultado: psicoResultado,
  conversas: conversas
};

/* ===================== ACESSO ===================== */
function normUser_(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); }
const ehCliente_ = u => u.perfil === 'Cliente';
const empresasDe_ = u => String(u.empresas || '').split(',').filter(Boolean);
/* dados do próprio usuário (a assinatura só vai para o dono dela) */
function meuUser_(u) { return Object.assign(pubUser_(u), { assinatura: u.assinatura || '' }); }
function pubUser_(u) { return { id: u.id, nome: u.nome, login: u.login, email: u.email || '', perfil: u.perfil, ativo: u.ativo, empresas: empresasDe_(u), perm: PERM[u.perfil] || {} }; }

function login(loginTxt, senha) {
  loginTxt = normUser_(loginTxt);   // entra pelo nome de usuário (ou pelo e-mail, se cadastrado)
  const u = rows_('Usuarios').filter(x => x.ativo !== 'Recusado').find(x => normUser_(x.login) === loginTxt || (x.email && normUser_(x.email) === loginTxt)), quem = u ? u.id : loginTxt;
  bloqueado_(quem);
  if (!u || hash_(String(senha || ''), u.salt) !== u.hash) {
    errou_(quem, u, loginTxt);
    Utilities.sleep(800);
    throw Error('Usuário ou senha incorretos.');
  }
  if (u.ativo === 'Pendente') throw Error('Seu cadastro ainda aguarda a aprovação do administrador.');
  if (u.ativo !== 'Sim') throw Error('Acesso desativado. Fale com o administrador.');
  const token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  const exp = new Date(Date.now() + DIAS_SESSAO * 864e5).toISOString();
  lock_(() => {
    const agora = agora_();
    // limpa sessões vencidas
    const sh = aba_('Sessoes');
    rows_('Sessoes').filter(s => s.expira === 'limpar' ? Date.parse(s.criado) < Date.now() - 200 * 864e5 : s.expira < agora).map(s => s._row).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
    append_('Sessoes', { token: token, usuario: u.id, criado: agora, expira: exp });
  });
  CacheService.getScriptCache().remove(chFalha_(quem)); log_(u, 'login', '');
  return { token: token, usuario: meuUser_(u), expira: exp, fraca: !!senhaFraca_(senha, u.login) };
}

/* ===================== SENHAS E ACESSOS ===================== */
const chFalha_ = q => 'falha:' + String(q).slice(0, 200);
function bloqueado_(q) { if (Number(CacheService.getScriptCache().get(chFalha_(q)) || 0) >= TENTATIVAS) throw Error('Muitas tentativas com senha errada. Espere ' + MIN_BLOQUEIO + ' minutos ou peça ao administrador para definir uma senha nova.'); }
function errou_(q, u, txt) {
  const c = CacheService.getScriptCache(), n = Number(c.get(chFalha_(q)) || 0) + 1; c.put(chFalha_(q), String(n), MIN_BLOQUEIO * 60);
  if (n === TENTATIVAS) log_(u, 'acesso bloqueado por tentativas', txt);
}
/* devolve o motivo se a senha for fraca; vazio se estiver boa */
function senhaFraca_(s, lg) {
  s = String(s || '');
  if (s.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
  if (!/[A-Za-zÀ-ú]/.test(s) || !/\d/.test(s)) return 'A senha precisa ter letras e números.';
  const n = normUser_(s); if (lg && lg.length > 2 && n.indexOf(lg) >= 0) return 'A senha não pode conter o nome de usuário.';
  if (/romseg/.test(n) || /^(senha|mudar|teste|abc|qwerty|admin)[^a-z]*\d+$/.test(n) || /^(.)\1+$/.test(s)) return 'Esta senha é muito fácil de adivinhar. Escolha outra.';
  return '';
}
function exigeSenha_(s, lg) { const m = senhaFraca_(s, lg); if (m) throw Error(m); }
/* derruba os acessos de um usuário em todos os aparelhos, menos o da sessão informada */
function derrubar_(id, menos) { const sh = aba_('Sessoes'); rows_('Sessoes').filter(s => s.usuario === id && s.token !== menos && s.expira !== 'limpar').map(s => s._row).sort((a, b) => b - a).forEach(r => sh.deleteRow(r)); }
/* Celular perdido ou saída da equipe: na próxima conexão, cada aparelho desse usuário apaga a cópia local */
function encerrarAcessos(token, id) {
  const adm = auth_(token, true);
  if (id === adm.id) throw Error('Para o seu próprio acesso, troque a senha: isso encerra os outros aparelhos.');
  return lock_(() => {
    const u = rows_('Usuarios').find(x => x.id === String(id)); if (!u) throw Error('Usuário não encontrado.');
    let n = 0; rows_('Sessoes').filter(s => s.usuario === u.id && s.expira !== 'limpar').forEach(s => { s.expira = 'limpar'; write_('Sessoes', s._row, s); n++; });
    log_(adm, 'encerrou acessos', u.login + ' (' + n + ')'); return n;
  });
}
/* ===================== BACKUP NOTURNO =====================
   Roda sozinho entre 22h e 6h (HORAS_BACKUP), sem ninguém com o portal aberto. Para ligar, execute "ativarBackup" uma vez no editor.
   Vai para Portal ROMSEG / Backups: uma cópia do banco por noite e, em "Fotos e documentos", uma cópia de cada arquivo novo. */
const HORAS_BACKUP = [22, 0, 2, 4], FUSO = 'America/Bahia';   // o Google inicia em algum minuto dentro da hora marcada
function ativarBackup() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'backupNoturno').forEach(t => ScriptApp.deleteTrigger(t));
  HORAS_BACKUP.forEach(h => ScriptApp.newTrigger('backupNoturno').timeBased().everyDays(1).atHour(h).inTimezone(FUSO).create());
  const p = PropertiesService.getScriptProperties(); p.setProperty('BACKUP_ATIVO', agora_()); p.deleteProperty('BACKUP_ULT');
  backupNoturno();   // já faz a primeira cópia, para conferir
  const erro = p.getProperty('BACKUP_ERRO');
  if (erro) throw Error('O backup foi programado, mas a primeira cópia falhou: ' + erro);
  Logger.log('PRONTO. Backup programado para todas as noites, entre 22h e 6h. Primeira cópia feita em Portal ROMSEG / Backups.');
  Logger.log('Fotos e documentos aguardando cópia: ' + (p.getProperty('BACKUP_FOTOS_FALTA') || '0'));
}
function backupNoturno() {
  const ini = Date.now(), p = PropertiesService.getScriptProperties();
  try { backupBanco_(p); backupFotos_(p, ini + 270000); p.deleteProperty('BACKUP_ERRO'); }   // o Google encerra em 6 minutos: para antes e continua na próxima hora marcada
  catch (e) { p.setProperty('BACKUP_ERRO', String(e && e.message || e).slice(0, 200)); }
}
function backupBanco_(p) {
  const noite = Utilities.formatDate(new Date(Date.now() - 12 * 36e5), FUSO, 'yyyy-MM-dd');   // das 22h às 6h conta como a mesma noite
  if (p.getProperty('BACKUP_ULT') && p.getProperty('BACKUP_NOITE') === noite) return;
  const pasta = subPasta_(pastaRaiz_(), 'Backups'), copia = lock_(() => db_().copy('Portal ROMSEG – Backup ' + noite));
  DriveApp.getFileById(copia.getId()).moveTo(pasta);
  const s = copia.getSheetByName('Sessoes'); if (s && s.getLastRow() > 1) s.getRange(2, 1, s.getLastRow() - 1, ABAS.Sessoes.length).clearContent();   // a cópia não leva acessos abertos
  p.setProperty('BACKUP_ULT', agora_()); p.setProperty('BACKUP_NOITE', noite);
  const l = [], it = pasta.getFiles(); while (it.hasNext()) { const f = it.next(), m = String(f.getName()).match(/^Portal ROMSEG – Backup (\d{4}-\d{2}-\d{2})$/); if (m) l.push({ f: f, d: m[1] }); }
  backupsVelhos_(l.map(x => x.d).filter((d, i, a) => a.indexOf(d) === i)).forEach(d => l.filter(x => x.d === d).forEach(x => x.f.setTrashed(true)));
}
function backupsVelhos_(dias) {
  const o = dias.slice().sort(), fica = {}; o.slice(-BACKUPS).forEach(d => fica[d] = 1);
  const mes = {}; o.forEach(d => { if (!mes[d.slice(0, 7)]) mes[d.slice(0, 7)] = d; }); Object.keys(mes).sort().slice(-12).forEach(m => fica[mes[m]] = 1);
  return o.filter(d => !fica[d]);
}
function backupFotos_(p, ate) {
  const l = rows_('Midias').filter(m => m.arquivo && !m.copia); let n = 0, feitas = {};
  const grava = () => { if (Object.keys(feitas).length) lock_(() => rows_('Midias').forEach(m => { if (feitas[m.chave] && !m.copia) { m.copia = feitas[m.chave]; write_('Midias', m._row, m); } })); feitas = {}; };
  if (l.length) {
    const pasta = subPasta_(subPasta_(pastaRaiz_(), 'Backups'), 'Fotos e documentos');
    for (let i = 0; i < l.length && Date.now() < ate; i++) {
      try { const f = DriveApp.getFileById(l[i].arquivo); feitas[l[i].chave] = f.makeCopy(limpaNome_(l[i].chave + ' - ' + f.getName()), pasta).getId(); n++; } catch (e) { }
      if (i % 25 === 24) grava();
    }
    grava();
  }
  p.setProperty('BACKUP_FOTOS_FALTA', String(l.length - n));
}
/* abre o arquivo original; se ele foi apagado do Drive, usa a cópia do backup */
function blobMidia_(m) { try { return DriveApp.getFileById(m.arquivo).getBlob(); } catch (e) { if (!m.copia) throw e; return DriveApp.getFileById(m.copia).getBlob(); } }
function auth_(token, soAdmin) {
  if (!token) throw Error('SESSAO|Faça login novamente.');
  const s = rows_('Sessoes').find(x => x.token === token);
  if (s && s.expira === 'limpar') throw Error('SESSAO|Acesso encerrado pelo administrador.');   // o aparelho apaga a cópia local
  if (!s || s.expira < agora_()) throw Error('SESSAO|Sua sessão expirou. Faça login novamente.');
  const u = rows_('Usuarios').find(x => x.id === s.usuario);
  if (!u || u.ativo !== 'Sim') throw Error('SESSAO|Acesso desativado.');
  if (soAdmin && u.perfil !== 'Administrador') throw Error('Acesso restrito ao administrador.');
  return u;
}

function sair(token) {
  lock_(() => { const s = rows_('Sessoes').find(x => x.token === token); if (s) aba_('Sessoes').deleteRow(s._row); });
  return true;
}

function trocarSenha(token, atual, nova) {
  const u = auth_(token);
  bloqueado_(u.id);
  if (hash_(String(atual || ''), u.salt) !== u.hash) { errou_(u.id, u, u.login); throw Error('Senha atual incorreta.'); }
  exigeSenha_(nova, u.login);
  if (String(nova) === String(atual)) throw Error('A nova senha precisa ser diferente da atual.');
  return lock_(() => {
    const x = rows_('Usuarios').find(y => y.id === u.id);
    x.salt = Utilities.getUuid(); x.hash = hash_(nova, x.salt); x.atualizado = agora_(); x.atualizadoPor = u.login;
    write_('Usuarios', x._row, x); derrubar_(u.id, token); log_(u, 'trocou a senha', ''); return true;
  });
}

function validaUsuario_(d) {
  const nome = String(d.nome || '').trim(), lg = normUser_(d.login), em = String(d.email || '').trim().toLowerCase();
  if (!nome) throw Error('Informe o nome.');
  if (!/^[a-z0-9._-]{3,30}$/.test(lg)) throw Error('Usuário inválido: use de 3 a 30 letras ou números, sem espaços (pode usar ponto). Ex.: romel ou maria.silva');
  if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) throw Error('E-mail inválido.');
  return { nome: nome.slice(0, 120), lg: lg, em: em };
}
function duplicado_(todos, id, lg, em) {
  todos = todos.filter(x => x.ativo !== 'Recusado');
  if (todos.some(x => x.id !== id && (normUser_(x.login) === lg || (x.email && normUser_(x.email) === lg)))) throw Error('Já existe alguém com este nome de usuário. Escolha outro.');
  if (em && todos.some(x => x.id !== id && x.email && x.email.toLowerCase() === em)) throw Error('Já existe usuário com este e-mail.');
}

/* Cadastro feito pela própria pessoa: fica "Pendente" até o administrador aprovar */
function cadastrar(d) {
  d = d || {};
  const v = validaUsuario_(d);
  exigeSenha_(d.senha, v.lg);
  return lock_(() => {
    const todos = rows_('Usuarios');
    if (todos.filter(x => x.ativo === 'Pendente').length >= 30) throw Error('Há muitos cadastros aguardando aprovação. Fale com o administrador.');
    duplicado_(todos, '', v.lg, v.em);
    const salt = Utilities.getUuid();
    const velho = todos.find(x => x.ativo === 'Recusado' && normUser_(x.login) === v.lg);   // reaproveita pedido recusado antes
    const u = { id: velho ? velho.id : Utilities.getUuid(), nome: v.nome, login: v.lg, email: v.em, perfil: 'Técnico', ativo: 'Pendente',
      salt: salt, hash: hash_(String(d.senha), salt), atualizado: agora_(), atualizadoPor: 'autocadastro' };
    if (velho) write_('Usuarios', velho._row, u); else append_('Usuarios', u);
    log_(u, 'pediu cadastro', v.lg);
    return { login: v.lg };
  });
}

/* Recusar um cadastro pendente (fica marcado como Recusado, sem acesso) */
function recusarUsuario(token, id) {
  const adm = auth_(token, true);
  return lock_(() => {
    const u = rows_('Usuarios').find(x => x.id === id);
    if (!u) return true;
    if (u.ativo !== 'Pendente') throw Error('Só é possível recusar cadastros pendentes. Para tirar o acesso, marque Ativo = Não.');
    u.ativo = 'Recusado'; u.atualizado = agora_(); u.atualizadoPor = adm.login;
    write_('Usuarios', u._row, u);
    log_(adm, 'recusou cadastro', u.login);
    return pubUser_(u);
  });
}

function salvarUsuario(token, d) {
  const adm = auth_(token, true);
  d = d || {};
  const v = validaUsuario_(d), nome = v.nome, lg = v.lg, em = v.em;
  if (PERFIS.indexOf(d.perfil) < 0) throw Error('Perfil inválido.');
  let emps = [];
  if (d.perfil === 'Cliente') {
    const existem = rows_('Empresas').map(e => e.id);
    emps = (Array.isArray(d.empresas) ? d.empresas : []).map(String).filter((x, i, a) => existem.indexOf(x) >= 0 && a.indexOf(x) === i).slice(0, 50);
    if (!emps.length) throw Error('Escolha a empresa do cliente.');
  }
  return lock_(() => {
    const todos = rows_('Usuarios');
    duplicado_(todos, d.id, lg, em);
    let u = d.id ? todos.find(x => x.id === d.id) : null;
    if (u && u.id === adm.id && (d.ativo !== 'Sim' || d.perfil !== 'Administrador')) throw Error('Você não pode desativar o seu próprio acesso.');
    const novo = !u;
    if (novo) u = { id: Utilities.getUuid() };
    u.nome = nome; u.login = lg; u.email = em; u.perfil = d.perfil; u.empresas = emps.join(','); u.ativo = d.ativo === 'Não' ? 'Não' : d.ativo === 'Pendente' ? 'Pendente' : 'Sim';
    if (d.senha) {
      exigeSenha_(d.senha, lg);
      u.salt = Utilities.getUuid(); u.hash = hash_(d.senha, u.salt);
      if (!novo) derrubar_(u.id, token); CacheService.getScriptCache().remove(chFalha_(u.id));
    } else if (novo) throw Error('Informe uma senha provisória para o novo usuário.');
    u.atualizado = agora_(); u.atualizadoPor = adm.login;
    if (novo) append_('Usuarios', u); else write_('Usuarios', u._row, u);
    log_(adm, novo ? 'novo usuário' : 'editou usuário', lg);
    return pubUser_(u);
  });
}

/* Assinatura do próprio usuário (PNG). Fica no Drive e só é entregue ao dono (exceções: assinaturaInstrutor e assinaturaComunicado). */
function salvarAssinatura(token, b64) {
  const u = auth_(token);   // o técnico da empresa cliente também cadastra a dele
  b64 = String(b64 || '');
  if (b64 && (b64.length > 300000 || !/^iVBOR[A-Za-z0-9+/]+={0,2}$/.test(b64))) throw Error('Imagem da assinatura inválida ou muito grande.');
  return lock_(() => {
    const x = rows_('Usuarios').find(y => y.id === u.id);
    let chave = '';
    if (b64) {
      chave = 'ass-' + Utilities.getUuid();
      const arq = subPasta_(pastaRaiz_(), 'Assinaturas dos usuários').createFile(Utilities.newBlob(Utilities.base64Decode(b64), 'image/png', 'Assinatura - ' + limpaNome_(x.nome) + '.png'));
      append_('Midias', { chave: chave, arquivo: arq.getId(), registro: 'assinatura:' + u.id, mime: 'image/png', criado: agora_(), criadoPor: u.login });
    }
    x.assinatura = chave; x.atualizado = agora_(); x.atualizadoPor = u.login;
    write_('Usuarios', x._row, x);
    log_(u, b64 ? 'cadastrou assinatura' : 'removeu assinatura', '');
    return meuUser_(x);
  });
}

/* ===================== EMPRESAS ===================== */
const CAMPOS_EMPRESA = ['codigo', 'razao', 'fantasia', 'cnpj', 'cpf', 'cnae', 'atividade', 'grau', 'fone', 'celular', 'email',
  'cep', 'logradouro', 'numero', 'bairro', 'cidade', 'uf', 'matriz', 'situacao', 'ativo', 'periodicidade', 'tecnicoResp', 'contrato', 'localVisita', 'histVisitas', 'tipoCliente', 'regraVisita', 'juntoVisita'];   // regraVisita e juntoVisita: lembrete e grupo de quem vai no mesmo dia

function importarEmpresas(token, linhas) {
  const adm = auth_(token, true);
  if (!Array.isArray(linhas) || linhas.length > 500) throw Error('Envie no máximo 500 empresas por vez.');
  return lock_(() => {
    const atuais = rows_('Empresas'), porCod = {};
    atuais.forEach(e => { if (e.codigo) porCod[e.codigo] = e; });
    const agora = agora_(), novas = [];
    let alt = 0;
    linhas.forEach(l => {
      const cod = String(l.codigo || '').trim();
      if (!cod || !String(l.razao || l.fantasia || '').trim()) return;
      const ex = porCod[cod];
      const o = ex || { id: Utilities.getUuid() };
      CAMPOS_EMPRESA.forEach(k => { if (l[k] != null) o[k] = String(l[k]).slice(0, 2000); });
      o.codigo = cod; o.ativo = o.ativo || 'Sim'; o.atualizado = agora; o.atualizadoPor = adm.login;
      if (ex) { write_('Empresas', ex._row, o); alt++; } else { novas.push(o); porCod[cod] = o; }
    });
    appendMany_('Empresas', novas);
    log_(adm, 'importou empresas', novas.length + ' novas, ' + alt + ' atualizadas');
    return { novas: novas.length, atualizadas: alt };
  });
}

function salvarEmpresa_(u, o) {
  if (!PERM[u.perfil].admin) throw Error('Só o administrador altera o cadastro de empresas.');
  if (!String(o.razao || o.fantasia || '').trim()) throw Error('Informe o nome da empresa.');
  const todas = rows_('Empresas');
  let e = todas.find(x => x.id === o.id);
  const novo = !e;
  if (novo) e = { id: String(o.id || Utilities.getUuid()) };
  CAMPOS_EMPRESA.forEach(k => { if (o[k] != null) e[k] = String(o[k]).slice(0, k === 'histVisitas' ? 40000 : 2000); });
  e.ativo = e.ativo || 'Sim'; e.atualizado = agora_(); e.atualizadoPor = u.login;
  if (novo) append_('Empresas', e); else write_('Empresas', e._row, e);
  return limpa_(e);
}

/* Contratos dos clientes: só o administrador anexa, vê e retira. Não entram na sincronização:
   os outros perfis nem ficam sabendo que o arquivo existe. Pasta: Portal ROMSEG / Contratos dos clientes / EMPRESA */
function contratos(token, emp) {
  auth_(token, true);
  return rows_('Midias').filter(m => m.registro === 'contrato:' + String(emp)).map(m => { let nome = 'Contrato'; try { nome = DriveApp.getFileById(m.arquivo).getName(); } catch (e) { } return { chave: m.chave, nome: nome, em: m.criado.slice(0, 10), por: m.criadoPor }; });
}
function anexarContrato(token, a) {
  const u = auth_(token, true); a = a || {};
  const nome = limpaNome_(a.nome), mime = ANEXOS_[(nome.split('.').pop() || '').toLowerCase()], b64 = String(a.b64 || '');
  if (!mime) throw Error('Tipo de arquivo não aceito. Use PDF, Word, Excel, JPG ou PNG.');
  if (!b64 || b64.length > 14000000) throw Error('O arquivo precisa ter até 10 MB.');
  const e = rows_('Empresas').find(x => x.id === String(a.empresa)); if (!e) throw Error('Empresa não encontrada. Sincronize e tente de novo.');
  const pasta = subPasta_(subPasta_(pastaRaiz_(), 'Contratos dos clientes'), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), chave = 'ctr-' + Utilities.getUuid();
  const arq = pasta.createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, nome));
  lock_(() => append_('Midias', { chave: chave, arquivo: arq.getId(), registro: 'contrato:' + e.id, mime: mime, criado: agora_(), criadoPor: u.login }));
  log_(u, 'anexou contrato', (e.fantasia || e.razao) + ' - ' + nome);
  return true;
}
function contrato_(chave) { const m = rows_('Midias').find(x => x.chave === String(chave) && /^contrato:/.test(x.registro)); if (!m) throw Error('Contrato não encontrado.'); return m; }
function baixarContrato(token, chave) { auth_(token, true); const m = contrato_(chave); return { mime: m.mime, b64: Utilities.base64Encode(blobMidia_(m).getBytes()) }; }
/* sai da lista do portal; o arquivo continua na pasta do Drive */
function retirarContrato(token, chave) {
  const u = auth_(token, true);
  return lock_(() => { const m = contrato_(chave); m.registro = m.registro.replace('contrato:', 'contrato-retirado:'); write_('Midias', m._row, m); log_(u, 'retirou contrato', m.registro); return true; });
}

/* ===================== REGISTROS (todos os módulos) ===================== */
function regPub_(r) {
  let dados = {}; try { dados = JSON.parse(r.json || '{}'); } catch (e) { }
  return { id: r.id, empresa: r.empresa, modulo: r.modulo, data: r.data, dados: dados, criado: r.criado, criadoPor: r.criadoPor, criadoPorId: r.criadoPorId || '',
    atualizado: r.atualizado, atualizadoPor: r.atualizadoPor, excluido: r.excluido === 'Sim' };
}

/* Quem é o responsável por uma ação (plano, RIO, auditoria ou CIPA) pode mudar só a situação dela, mesmo sem ter criado o registro.
   Compara o que está gravado com o que chegou: qualquer outra diferença, ou ação de outra pessoa, continua barrada. */
function soMinhasAcoes_(u, ex, o) {
  if (ex.excluido === 'Sim' || ehCliente_(u) || !(PERM[u.perfil] || {}).lancar || String(o.data || '').slice(0, 10) !== String(ex.data || '').slice(0, 10)) return false;
  const nm = t => normUser_(t).replace(/\s+/g, ' '), meu = t => !!nm(t) && nm(t) === nm(u.nome), k = { rio: 'plano', auditoria: 'itens', cipa: 'deliberacoes' }[ex.modulo];
  let a, b; try { a = JSON.parse(ex.json || '{}'); b = JSON.parse(JSON.stringify(o.dados || {})); } catch (e) { return false; }
  const livre = (x, campos) => { campos.forEach(c => delete x[c]); }, igual = v => JSON.stringify(v, (c, y) => y && typeof y === 'object' && !Array.isArray(y) ? Object.keys(y).sort().reduce((n, z) => { n[z] = y[z]; return n; }, {}) : y);
  const st = ['Aberta', 'Pendente', 'Em andamento', 'Concluída'];
  if (ex.modulo === 'plano') { if (!meu(a.responsavel) || st.indexOf(b.status) < 0) return false;
    const x = a.anexos || [], y = b.anexos || []; if (!Array.isArray(y) || y.length > 10 || !x.every((f, i) => igual(f) === igual(y[i]))) return false;   // evidências: o responsável acrescenta, mas não retira as que já estavam
    livre(a, ['status', 'conclusao', 'anexos']); livre(b, ['status', 'conclusao', 'anexos']); return igual(a) === igual(b); }
  if (!k || !Array.isArray(a[k]) || !Array.isArray(b[k]) || a[k].length !== b[k].length) return false;
  let n = 0;
  a[k].forEach((x, i) => { const y = b[k][i]; if (x && y && x.acao && meu(x.resp) && st.indexOf(y.status) >= 0) { n++; livre(x, ['status', 'feitaEm']); livre(y, ['status', 'feitaEm']); } });
  return n > 0 && igual(a) === igual(b);
}
/* Qualquer pessoa da equipe pode acrescentar arquivos a um registro do controle de validades, sem mudar nem retirar o que já existe */
function soMaisArquivos_(u, ex, o) {
  if (ex.modulo !== 'validade' || ex.excluido === 'Sim' || ehCliente_(u) || !(PERM[u.perfil] || {}).lancar || String(o.data || '').slice(0, 10) !== String(ex.data || '').slice(0, 10)) return false;
  let a, b; try { a = JSON.parse(ex.json || '{}'); b = JSON.parse(JSON.stringify(o.dados || {})); } catch (e) { return false; }
  const x = a.anexos || [], y = b.anexos || []; delete a.anexos; delete b.anexos;
  const plano = v => JSON.stringify(Object.keys(v).sort().map(k => [k, v[k]]));
  return Array.isArray(y) && y.length > x.length && x.every((f, i) => y[i] && plano(f) === plano(y[i])) && plano(a) === plano(b);
}
function salvarRegistro_(u, o, todos) {
  const perm = PERM[u.perfil];
  if (ehCliente_(u) && ['indicador', 'comportamental', 'extintor', 'auditoria', 'funcionarios'].indexOf(o.modulo) < 0) throw Error('Sem permissão.');
  if (!podeVer_(u, o.modulo, o.dados)) throw Error('Sem permissão.');
  if ((o.modulo === 'pgrcampo' || o.modulo === 'pgrcliente' || o.modulo === 'pgrentrev') && perm.tar !== true && !(perm.tar && respNoProc_(todos, (o.dados || {}).tarefa, o.modulo === 'pgrcampo' ? ['visita'] : o.modulo === 'pgrentrev' ? ['visita', 'psico', 'elab'] : ['formcli', 'elab'], u))) throw Error('Sem permissão.');
  if (!/^[\w-]{8,80}$/.test(String(o.id || ''))) throw Error('Identificador inválido.');
  if (MODULOS.indexOf(o.modulo) < 0) throw Error('Módulo inválido.');
  if (!o.empresa) throw Error('Registro sem empresa.');
  if (o.empresa === '*' && ['agenda', 'semana', 'servico', 'interno', 'treinamento', 'tarefa', 'campanha'].indexOf(o.modulo) < 0) throw Error('Registro sem empresa.');
  const ex = todos.find(x => x.id === o.id);
  if (ex && (ex.modulo !== o.modulo || (o.modulo !== 'agenda' && ex.empresa !== String(o.empresa)))) throw Error('Identificador já usado em outro registro.');
  if (ex && !podeVer_(u, ex.modulo, ex.json)) throw Error('Sem permissão.');
  if (o.modulo === 'riorasc') return salvarRasc_(u, o, ex, todos);
  if (o.modulo === 'agenda') return salvarAgenda_(u, o, ex, todos);
  if (o.modulo === 'semana') return salvarSemana_(u, o, ex, todos);
  if (o.modulo === 'servico') return salvarServico_(u, o, ex, todos);
  if (o.modulo === 'indicador') return salvarIndicador_(u, o, ex, todos);
  if (o.modulo === 'funcionarios') return salvarFuncionarios_(u, o, ex, todos);
  if (o.modulo === 'comportamental') return salvarComportamental_(u, o, ex, todos);
  if (o.modulo === 'extintor') return salvarExtintor_(u, o, ex, todos);
  if (o.modulo === 'auditoria' && ehCliente_(u)) return salvarPatrulhaCliente_(u, o, ex, todos);
  if (o.modulo === 'interno') return salvarInterno_(u, o, ex, todos);
  if (o.modulo === 'pendencia') return salvarPendencia_(u, o, ex, todos);
  if (o.modulo === 'solicitacao') return salvarSolicitacao_(u, o, ex, todos);
  if (o.modulo === 'treinamento') return salvarTreinamento_(u, o, ex, todos);
  if (o.modulo === 'tarefa') return salvarTarefa_(u, o, ex, todos);
  if (o.modulo === 'campanha') return salvarCampanha_(u, o, ex, todos);
  if (o.modulo === 'pgrcliente') return reabrirForm_(u, o, ex);
  if (o.modulo === 'pgrentrev' && o.id !== 'ent-' + String((o.dados || {}).tarefa)) throw Error('Entrevista inválida.');   // uma entrevista por processo
  if (o.modulo === 'rio') {
    const d = o.dados || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) throw Error('RIO sem data da ocorrência.');
    if (['Acidente', 'Incidente', 'Desvio crítico'].indexOf(d.tipoOcorr) < 0) throw Error('RIO sem tipo de ocorrência.');
    if (!String(d.descricao || '').trim()) throw Error('RIO sem descrição.');
  }
  if (o.modulo === 'dds') {
    const d = o.dados || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) throw Error('Registro sem data.');
    if (d.tipo !== 'DDS' && d.tipo !== 'Campanha') throw Error('Informe se é DDS ou campanha.');
    if (!String(d.tema || '').trim() || String(d.tema).length > 150) throw Error('Registro sem tema.');
    if (!Array.isArray(d.anexos) || d.anexos.length > 10) throw Error('São até 10 arquivos por registro.');
  }
  if (ex) {
    const valSec = ex.modulo === 'validade' && perm.trei === true && ex.excluido !== 'Sim';   // a secretária corrige qualquer lançamento do controle de validades
    if (!(perm.editar === true || valSec || (perm.editar === 'proprios' && (ex.criadoPorId ? ex.criadoPorId === u.id : ex.criadoPor === u.login))) && !soMinhasAcoes_(u, ex, o) && !soMaisArquivos_(u, ex, o)) throw Error('Sem permissão para alterar este registro.');
    // conflito: alguém salvou depois da versão que este aparelho editou
    if ((o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  } else if (!perm.lancar) throw Error('Sem permissão para lançar.');
  if (o.modulo === 'rio') numeraRio_(o, ex, todos);
  if (o.modulo === 'pgrcampo' && o.dados && o.dados.assin) {   // quem assina a ficha é quem está usando o portal
    let a0 = {}; if (ex) { try { a0 = JSON.parse(ex.json || '{}').assin || {}; } catch (e) { } }
    if (a0.chave !== o.dados.assin.chave) { if (ex && ex.criadoPorId && ex.criadoPorId !== u.id) throw Error('Só o técnico que fez a ficha pode assinar.'); o.dados.assin.por = u.nome; o.dados.assin.porId = u.id; }
  }
  const json = JSON.stringify(o.dados || {});
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = String(o.empresa); r.modulo = o.modulo; r.data = String(o.data || '').slice(0, 10); r.json = json;
  r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  if (o.modulo === 'rio') { try { organizarMidiasRio_(r, o.dados); } catch (e) { } }   // organização do Drive nunca impede salvar
  if (o.modulo === 'inspecao') { try { organizarMidiasInsp_(r, o.dados); } catch (e) { } }
  if (o.modulo === 'auditoria') { try { organizarMidiasInsp_(r, o.dados); } catch (e) { } }
  return { obj: regPub_(r) };
}

/* RIO em aberto: cópia do que está sendo preenchido, sem fotos nem assinaturas. Só quem começou grava; sai quando o RIO é salvo. */
function salvarRasc_(u, o, ex, todos) {
  if (!PERM[u.perfil].lancar || (ex && ex.criadoPorId !== u.id)) throw Error('Sem permissão.');
  const json = JSON.stringify(o.dados || {});
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id };
  r.empresa = String(o.empresa); r.modulo = 'riorasc'; r.data = String(o.data || '').slice(0, 10); r.json = json; r.excluido = ''; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* Dados mensais para os indicadores: um registro por empresa e por mês.
   O cliente lança só os da empresa dele; a equipe da Romseg também pode lançar e corrigir. */
function salvarIndicador_(u, o, ex, todos) {
  const d = o.dados || {}, emp = String(o.empresa);
  if (ehCliente_(u) ? empresasDe_(u).indexOf(emp) < 0 : !PERM[u.perfil].lancar) throw Error('Sem permissão para esta empresa.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(d.mes || '')) throw Error('Mês inválido.');
  if (String(o.id) !== 'ind-' + emp + '-' + d.mes) throw Error('Identificador inválido.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const json = JSON.stringify(d);
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = emp; r.modulo = 'indicador'; r.data = d.mes + '-01'; r.json = json; r.excluido = ''; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  try { organizarMidiasTreino_(r, d); } catch (e) { }   // organização do Drive nunca impede salvar
  return { obj: regPub_(r) };
}

/* Lista de funcionários da empresa (matrícula, nome e função), enviada pelo cliente ou pela equipe. Alimenta a matriz de treinamento.
   Em partes de até 200 pessoas: funcionarios-<empresa>-1, -2… */
function salvarFuncionarios_(u, o, ex, todos) {
  const d = o.dados || {}, emp = String(o.empresa), txt = (x, n) => typeof x === 'string' && x.trim() && x.length <= n;
  if (ehCliente_(u) ? empresasDe_(u).indexOf(emp) < 0 : !PERM[u.perfil].lancar) throw Error('Sem permissão para esta empresa.');
  if (String(o.id).indexOf('funmes-') === 0) return salvarFunMes_(u, o, ex, todos, emp, d);
  if (String(o.id).indexOf('funcionarios-' + emp + '-') !== 0 || !/^([1-9]|[1-4]\d|50)$/.test(String(o.id).slice(('funcionarios-' + emp + '-').length))) throw Error('Identificador inválido.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  if (!Array.isArray(d.l) || d.l.length > 200 || d.l.some(p => !Array.isArray(p) || !txt(p[0], 20) || !txt(p[1], 100) || !txt(p[2], 80))) throw Error('Lista incompleta: cada funcionário precisa de matrícula, nome completo e função.');
  const json = JSON.stringify({ em: String(d.em || '').slice(0, 10), l: d.l.map(p => [p[0], p[1], p[2]]) });
  if (json.length > 48000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = emp; r.modulo = 'funcionarios'; r.data = String(o.data || '').slice(0, 10); r.json = json; r.excluido = ''; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* O que mudou na lista de funcionários em cada mês: funmes-<empresa>-<AAAA-MM> (quem entrou, quem saiu e o que foi alterado) */
function salvarFunMes_(u, o, ex, todos, emp, d) {
  const n = x => Math.max(0, Math.min(100000, Math.floor(Number(x) || 0))), pes = p => Array.isArray(p) && p.length === 3 && p.every(t => typeof t === 'string' && t.length <= 100), lista = l => Array.isArray(l) && l.every(pes);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(d.mes || '') || String(o.id) !== 'funmes-' + emp + '-' + d.mes) throw Error('Identificador inválido.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const g = { mes: d.mes, em: String(d.em || '').slice(0, 10), n: n(d.n), ini: d.ini === true, nEnt: n(d.nEnt), nSai: n(d.nSai), nMud: n(d.nMud) };
  if (d.ent) { if (!lista(d.ent) || !lista(d.sai) || !Array.isArray(d.mud) || !d.mud.every(p => lista(p) && p.length === 2)) throw Error('Resumo da lista inválido.'); g.ent = d.ent; g.sai = d.sai; g.mud = d.mud; }
  const json = JSON.stringify(g); if (json.length > 48000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = emp; r.modulo = 'funcionarios'; r.data = d.mes + '-01'; r.json = json; r.excluido = ''; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* Auditoria comportamental: a equipe da Romseg lança em qualquer empresa; o cliente, só na dele. Os desvios alimentam os indicadores.
   Só quem criou, ou o administrador, muda o conteúdo. A situação das ações, qualquer pessoa com acesso à empresa. */
function salvarComportamental_(u, o, ex, todos) {
  const d = o.dados || {}, emp = String(o.empresa), dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || ''), int = x => Number(x) > 0 && Number(x) % 1 === 0 && Number(x) < 100000, tem = x => !!String(x || '').trim();
  if (ehCliente_(u) ? empresasDe_(u).indexOf(emp) < 0 : !PERM[u.perfil].lancar) throw Error('Sem permissão para esta empresa.');
  if (String(o.id).indexOf('cmp-' + emp + '-') !== 0) throw Error('Identificador inválido.');
  if (ex && ex.excluido === 'Sim') throw Error('Esta auditoria foi excluída.');
  if (ex && PERM[u.perfil].editar !== true && ex.criadoPorId !== u.id && !soSituacao_(ex, o)) throw Error('Só quem fez a auditoria pode alterar o conteúdo dela.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  if (!dia(d.data) || !tem(d.auditor) || !tem(d.setor) || !int(d.pessoas) || !Array.isArray(d.itens)) throw Error('Auditoria incompleta: confira data, auditor, setor e pessoas observadas.');
  d.itens.forEach((x, i) => {
    if (!x || !/^(A[1-4]|B([1-9]|10)|C[1-7]|D[1-3]|E[1-3]|F[1-3])$/.test(x.cod || '') || !int(x.qtd) || !tem(x.desc) || ['Sim', 'Não'].indexOf(x.resolvido) < 0) throw Error('Desvio ' + (i + 1) + ' incompleto.');
    if (x.resolvido === 'Não' && (!tem(x.acao) || !tem(x.resp) || !dia(x.prazo) || ['Aberta', 'Em andamento', 'Concluída'].indexOf(x.status) < 0)) throw Error('Informe ação, responsável, prazo e situação do desvio ' + (i + 1) + '.');
  });
  if (d.assin) { let a0 = {}; if (ex) { try { a0 = JSON.parse(ex.json || '{}').assin || {}; } catch (e) { } } if (a0.chave !== d.assin.chave) d.assin.porId = u.id; }   // em qual acesso a assinatura foi feita
  const json = JSON.stringify(d);
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = emp; r.modulo = 'comportamental'; r.data = d.data; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  try { organizarMidiasInsp_(r, d); } catch (e) { }
  return { obj: regPub_(r) };
}
/* Extintores e hidrantes. k equip: cadastro (id ext-…), que a equipe e o cliente da empresa mantêm.
   k insp: inspeções de uma pessoa em um mês (id exi-…); só ela, ou o administrador, muda o conteúdo; a situação das ações, todos. */
function salvarExtintor_(u, o, ex, todos) {
  const d = o.dados || {}, emp = String(o.empresa), dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || ''), tem = x => !!String(x || '').trim(), hid = x => x.te === 'Hidrante';
  if (ehCliente_(u) ? empresasDe_(u).indexOf(emp) < 0 : !PERM[u.perfil].lancar) throw Error('Sem permissão para esta empresa.');
  if (['equip', 'insp'].indexOf(d.k) < 0 || String(o.id).indexOf((d.k === 'equip' ? 'ext-' : 'exi-') + emp + '-') !== 0) throw Error('Identificador inválido.');
  if (ex && ex.excluido === 'Sim') throw Error('Este registro foi excluído.');
  if (d.k === 'insp' && ex && PERM[u.perfil].editar !== true && ex.criadoPorId !== u.id && !soSituacao_(ex, o)) throw Error('Só quem fez a inspeção pode alterar o conteúdo dela.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  if (d.k === 'equip') {
    if (['Extintor', 'Hidrante'].indexOf(d.te) < 0 || !tem(d.numero) || !tem(d.local)) throw Error('Informe o número e o local do equipamento.');
    if (!hid(d) && ['AP', 'ABC', 'BC', 'CO2', 'EM'].indexOf(d.tipo) < 0) throw Error('Escolha o tipo do extintor.');
    if ([d.vRec, d.vTeste, d.vMang].some(x => x && !dia(x))) throw Error('Data de validade inválida.');
  } else {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(d.mes || '') || !Array.isArray(d.itens)) throw Error('Mês inválido.');
    d.itens.forEach(x => {
      if (!x || !tem(x.eq) || !dia(x.data) || x.data.slice(0, 7) !== d.mes || !tem(x.por) || !Array.isArray(x.nc) || ['Sim', 'Retirado para recarga', 'Não localizado'].indexOf(x.nl) < 0) throw Error('Inspeção incompleta.');
      const nc = x.nl === 'Não localizado' || x.nc.length || (x.falta || []).length;
      if (nc && (!tem(x.obs) || ['Sim', 'Não'].indexOf(x.resolvido) < 0)) throw Error('Descreva a não conformidade e informe se foi resolvida.');
      if (x.resolvido === 'Não' && (!tem(x.acao) || !tem(x.resp) || !dia(x.prazo) || ['Aberta', 'Em andamento', 'Concluída'].indexOf(x.status) < 0)) throw Error('Informe ação, responsável, prazo e situação.');
    });
  }
  const json = JSON.stringify(d);
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = emp; r.modulo = 'extintor'; r.data = d.k === 'insp' ? d.mes + '-01' : String(o.data || '').slice(0, 10); r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  if (d.k === 'insp') { try { organizarMidiasInsp_(r, d); } catch (e) { } }
  return { obj: regPub_(r) };
}
/* Patrulha (módulo auditoria) lançada pelo técnico da empresa cliente. Ele vê as finalizadas pela Romseg e as da própria empresa;
   muda o conteúdo só das que ele fez e, nas demais, apenas a situação das ações. */
function vePatrulha_(u, r, cli) {
  if (r.modulo !== 'auditoria' || empresasDe_(u).indexOf(r.empresa) < 0) return false;
  if (r.criadoPorId === u.id || cli[r.criadoPorId]) return true;
  try { return JSON.parse(r.json || '{}').status === 'Finalizada'; } catch (e) { return false; }
}
const usuariosCliente_ = () => rows_('Usuarios').reduce((m, x) => { if (x.perfil === 'Cliente') m[x.id] = 1; return m; }, {});
function salvarPatrulhaCliente_(u, o, ex, todos) {
  const d = o.dados || {}, emp = String(o.empresa);
  if (empresasDe_(u).indexOf(emp) < 0) throw Error('Sem permissão para esta empresa.');
  if (!ex && String(o.id).indexOf('aud-' + emp + '-') !== 0) throw Error('Identificador inválido.');
  if (ex && (ex.excluido === 'Sim' || !vePatrulha_(u, ex, usuariosCliente_()))) throw Error('Sem permissão.');
  if (ex && ex.criadoPorId !== u.id && !soSituacao_(ex, o, true)) throw Error('Só quem fez o Olhar Seguro pode alterar o conteúdo dele.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '') || !Array.isArray(d.itens) || d.itens.some(x => !x || ['Aberta', 'Em andamento', 'Concluída'].indexOf(x.status) < 0)) throw Error('Olhar Seguro incompleto.');
  if (d.assin) { let a0 = {}; if (ex) { try { a0 = JSON.parse(ex.json || '{}').assin || {}; } catch (e) { } } if (a0.chave !== d.assin.chave) d.assin.porId = u.id; }
  const json = JSON.stringify(d);
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = emp; r.modulo = 'auditoria'; r.data = d.data; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  try { organizarMidiasInsp_(r, d); } catch (e) { }
  return { obj: regPub_(r) };
}
/* verdadeiro quando a única diferença é a situação das ações (patrulha: toda ocorrência com ação) */
function soSituacao_(ex, o, patrulha) {
  const limpa = v => { const c = JSON.parse(typeof v === 'string' ? v : JSON.stringify(v || {})); (c.itens || []).forEach(x => { if (x && (patrulha ? x.acao : x.resolvido === 'Não')) { delete x.status; delete x.feitaEm; } }); return JSON.stringify(c, (k, y) => y && typeof y === 'object' && !Array.isArray(y) ? Object.keys(y).sort().reduce((n, z) => { n[z] = y[z]; return n; }, {}) : y); };
  try { return limpa(ex.json || '{}') === limpa(o.dados); } catch (e) { return false; }
}
/* fotos que o cliente pode enviar e ver: só as das auditorias comportamentais e das inspeções de extintores da empresa dele */
const midiaDoCliente_ = (u, registro) => empresasDe_(u).some(e => ['cmp-', 'exi-', 'aud-', 'ind-'].some(p => String(registro || '').indexOf(p + e + '-') === 0));

/* ===================== TREINAMENTOS =====================
   matriz e pessoas = quadro de treinamentos obrigatórios por funcionário.
   dados.k: turma | hist (feito antes do portal) | cfg (como a empresa é acompanhada) | curso e instrutor (empresa '*').
   Administrador e secretária lançam; técnicos consultam; clientes não recebem. */
function salvarTreinamento_(u, o, ex, todos) {
  const pTr = PERM[u.perfil].trei; if (pTr !== true && pTr !== 'ver') throw Error('Sem permissão.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const d = o.dados || {}, dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || ''), geral = d.k === 'curso' || d.k === 'instrutor'; let ant = {};
  if (ex) { try { ant = JSON.parse(ex.json || '{}'); } catch (e) { } }
  if (pTr === 'ver' && ['matriz', 'pessoas', 'cfg', 'hist'].indexOf(d.k) < 0) {   // técnico: no cadastro geral, só inclui curso novo ou define a validade dele
    const sem = x => { const c = JSON.parse(JSON.stringify(x)); delete c.meses; return JSON.stringify(Object.keys(c).sort().map(k => [k, c[k]])); };
    if (d.k !== 'curso' || (ex && (ex.excluido === 'Sim' || sem(ant) !== sem(d)))) throw Error('Sem permissão.');
  }
  if (['turma', 'hist', 'cfg', 'curso', 'instrutor', 'matriz', 'pessoas'].indexOf(d.k) < 0 || (ex && ant.k !== d.k)) throw Error('Tipo de registro inválido.');
  if (geral !== (o.empresa === '*')) throw Error('Empresa inválida.');
  if (geral && !String(d.nome || '').trim()) throw Error('Informe o nome.');
  if (d.k === 'curso' && d.carga && !(Number(d.carga) > 0)) throw Error('Carga horária inválida.');
  if (d.k === 'instrutor') {   // a assinatura entra só por salvarAssinaturaInstrutor; quem liga o instrutor a um usuário é o administrador
    const adm = PERM[u.perfil].admin;
    if (!adm && ant.usuario) throw Error('Só o administrador altera um instrutor que usa o portal.');
    if (!adm) d.usuario = '';
    d.ass = ant.ass || '';
  }
  if (d.k === 'matriz' && (!Array.isArray(d.cursos) || !Array.isArray(d.todos) || !d.cargos || typeof d.cargos !== 'object')) throw Error('Matriz inválida.');
  if (d.k === 'pessoas' && (!Array.isArray(d.l) || d.l.some(p => !p || !String(p.nome || '').trim() || Object.keys(p.d || {}).some(c => !dia(p.d[c]))))) throw Error('Há funcionário sem nome ou com data inválida.');
  if (d.k === 'cfg' && (['func', 'curso'].indexOf(d.modo) < 0 || !Array.isArray(d.fora))) throw Error('Acompanhamento inválido.');
  if (d.k === 'turma' || d.k === 'hist') {
    if (!d.cursoId || !String(d.curso || '').trim()) throw Error('Escolha o treinamento.');
    if (!Array.isArray(d.participantes) || d.participantes.some(p => !p || !String(p.nome || '').trim())) throw Error('Há participante sem nome.');
    if (!/^\d{1,3}$/.test(String(d.meses || 0))) throw Error('Validade inválida.');
    if (d.renova !== undefined && (!Array.isArray(d.renova) || d.renova.length > 50 || d.renova.some(x => !/^[\w-]{1,80}$/.test(String(x))))) throw Error('Renovação inválida.');
    if (d.vencFixo !== undefined && (d.k !== 'hist' || !dia(d.vencFixo))) throw Error('Vencimento inválido.');
    if ((d.k === 'hist' || d.confirmadaEm) && !d.vencFixo && !dia(d.data)) throw Error('Informe a data do treinamento.');
    if (d.dataFim && (!dia(d.dataFim) || d.dataFim < d.data)) throw Error('O término não pode ser antes do início.');
  }
  if (d.k === 'turma') {
    if (['Em andamento', 'Concluída', 'Cancelada'].indexOf(d.status) < 0) throw Error('Situação inválida.');
    if (d.presOkEm && !d.confirmadaEm) throw Error('Confirme a data antes das presenças.');
    if (d.presOkEm && !d.participantes.some(p => p.ok)) throw Error('Marque pelo menos um presente.');
    [['confirmadaEm', 'confirmadaPor'], ['presOkEm', 'presPor'], ['certEm', 'certPor']].forEach(c => { if (d[c[0]] && !ant[c[0]]) d[c[1]] = u.nome; });
  }
  const json = JSON.stringify(d);
  if (json.length > 45000) throw Error('Lista grande demais. Divida em mais de uma turma.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = String(o.empresa); r.modulo = 'treinamento'; r.data = String(d.data || o.data || '').slice(0, 10); r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* Cronograma de campanhas: montado pelo administrador e pela secretária, uma vez para várias empresas. A técnica recebe para ver */
function salvarCampanha_(u, o, ex, todos) {
  if (PERM[u.perfil].trei !== true) throw Error('Sem permissão.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const d = o.dados || {}, dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || ''), tema = String(d.tema || '').trim();
  if (o.empresa !== '*') throw Error('Empresa inválida.');
  if (!tema || tema.length > 150) throw Error('Informe o tema da campanha.');
  if (!dia(d.ini) || !dia(d.fim) || d.fim < d.ini) throw Error('Período da campanha inválido.');
  if (!Array.isArray(d.empresas) || !d.empresas.length || d.empresas.some(x => !/^[\w-]{1,80}$/.test(String(x)))) throw Error('Marque pelo menos uma empresa.');
  if (!Array.isArray(d.anexos) || d.anexos.length > 10) throw Error('São até 10 arquivos por campanha.');
  const json = JSON.stringify({ tema: tema, ini: d.ini, fim: d.fim, obs: String(d.obs || '').slice(0, 2000), empresas: d.empresas.map(String), anexos: d.anexos });
  if (json.length > 45000) throw Error('Empresas demais em uma campanha. Divida em duas.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id };
  r.empresa = '*'; r.modulo = 'campanha'; r.data = d.ini; r.json = json; r.excluido = ''; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* Assinatura de instrutor que não usa o portal: cadastrada pela secretária ou pelo administrador */
function salvarAssinaturaInstrutor(token, id, b64) {
  const u = auth_(token); b64 = String(b64 || '');
  if (PERM[u.perfil].trei !== true) throw Error('Sem permissão.');
  if (b64 && (b64.length > 300000 || !/^iVBOR[A-Za-z0-9+\/]+={0,2}$/.test(b64))) throw Error('Imagem da assinatura inválida ou muito grande.');
  return lock_(() => {
    const r = rows_('Registros').find(x => x.id === String(id) && x.modulo === 'treinamento' && x.excluido !== 'Sim'), d = r ? JSON.parse(r.json || '{}') : {};
    if (d.k !== 'instrutor') throw Error('Instrutor não encontrado. Sincronize e tente de novo.');
    if (d.usuario) throw Error('Este instrutor usa o portal: a assinatura é a que ele mesmo cadastra em Minha assinatura.');
    let chave = '';
    if (b64) {
      chave = 'ass-' + Utilities.getUuid();
      const arq = subPasta_(pastaRaiz_(), 'Assinaturas dos usuários').createFile(Utilities.newBlob(Utilities.base64Decode(b64), 'image/png', 'Assinatura - ' + limpaNome_(d.nome) + '.png'));
      append_('Midias', { chave: chave, arquivo: arq.getId(), registro: 'assinatura:instrutor-' + r.id, mime: 'image/png', criado: agora_(), criadoPor: u.login });
    }
    d.ass = chave; r.json = JSON.stringify(d); r.atualizado = agora_(); r.atualizadoPor = u.login; write_('Registros', r._row, r);
    log_(u, (b64 ? 'cadastrou' : 'removeu') + ' assinatura de instrutor', d.nome);
    return regPub_(r);
  });
}
/* Entrega a assinatura do instrutor para emitir os certificados de uma turma. Só administrador e secretária; cada uso fica no log. */
function assinaturaInstrutor(token, a) {
  const u = auth_(token); a = a || {}; if (PERM[u.perfil].trei !== true) throw Error('Sem permissão.');
  const regs = rows_('Registros').filter(x => x.modulo === 'treinamento'), le = id => { const r = regs.find(x => x.id === String(id)); return r ? JSON.parse(r.json || '{}') : {}; };
  let id = a.instrutor, t = null;
  if (a.turma) { t = le(a.turma); if (t.k !== 'turma' || regs.some(x => x.id === String(a.turma) && x.excluido === 'Sim') || !t.confirmadaEm || t.status === 'Cancelada') throw Error('Turma sem data confirmada. Sincronize e tente de novo.'); id = t.instrutor; }
  const i = le(id); if (i.k !== 'instrutor') throw Error('Instrutor não encontrado.');
  if (!t && i.usuario && i.usuario !== u.id) throw Error('Sem permissão.');
  const chave = i.usuario ? (rows_('Usuarios').find(x => x.id === i.usuario && x.ativo === 'Sim') || {}).assinatura : i.ass, m = chave && rows_('Midias').find(x => x.chave === chave && /^assinatura:/.test(x.registro));
  if (!m) return '';
  if (t) log_(u, 'emitiu certificados com a assinatura de ' + i.nome, t.curso + ' ' + a.turma);
  return Utilities.base64Encode(blobMidia_(m).getBytes());
}

/* Entrega à equipe a assinatura de quem assina o comunicado de estabilidade da CIPA, com autorização dele (23/12/2026).
   Só para quem lança registros e só para empresa com processo da CIPA; cada uso fica no log. */
const ASSINA_ESTAB = 'Romel Dias';
function assinaturaComunicado(token, a) {
  const u = auth_(token), emp = String((a || {}).empresa || ''); if (ehCliente_(u) || !(PERM[u.perfil] || {}).lancar) throw Error('Sem permissão.');
  if (!emp || !rows_('Registros').some(x => x.modulo === 'cipa' && x.empresa === emp && x.excluido !== 'Sim')) throw Error('Esta empresa não tem processo da CIPA sincronizado.');
  const a1 = assRomel_(); if (!a1) return '';
  log_(u, 'gerou comunicado de estabilidade com a assinatura de ' + a1.nome, emp);
  return Utilities.base64Encode(blobMidia_(a1.m).getBytes());
}
/* a imagem que ele mesmo cadastrou em Minha assinatura */
function assRomel_() {
  const pu = n => { const p = normUser_(n).split(/\s+/); return p[0] + ' ' + p[p.length - 1]; }, donos = rows_('Usuarios').filter(x => x.ativo === 'Sim' && !ehCliente_(x) && x.assinatura && pu(x.nome) === pu(ASSINA_ESTAB));
  if (donos.length !== 1) return null;   // sem cadastro, ou dois usuários com o mesmo nome: não arrisca a assinatura errada
  const m = rows_('Midias').find(x => x.chave === donos[0].assinatura && x.registro === 'assinatura:' + donos[0].id); return m ? { nome: donos[0].nome, m: m } : null;
}
/* Entrega a assinatura do responsável técnico para os certificados, com autorização dele (28/12/2026). Só para certificado:
   de turma com data confirmada (administrador e secretária) ou do treinamento da CIPA já apurada (quem lança registros). Cada uso fica no log. */
function assinaturaResponsavel(token, a) {
  const u = auth_(token), pf = PERM[u.perfil] || {}; a = a || {}; if (ehCliente_(u) || !(a.turma ? pf.trei === true : pf.lancar)) throw Error('Sem permissão.');
  const id = String(a.turma || a.processo || ''), r = id && rows_('Registros').find(x => x.id === id && x.modulo === (a.turma ? 'treinamento' : 'cipa') && x.excluido !== 'Sim'), d = r ? JSON.parse(r.json || '{}') : {};
  if (a.turma ? d.k !== 'turma' || !d.confirmadaEm || d.status === 'Cancelada' : !d.resultado) throw Error('Treinamento não encontrado ou sem data confirmada. Sincronize e tente de novo.');
  const x = assRomel_(); if (!x) return '';
  log_(u, 'emitiu certificados com a assinatura do responsável técnico, ' + x.nome, (d.curso || 'CIPA') + ' ' + id);
  return Utilities.base64Encode(blobMidia_(x.m).getBytes());
}

/* ===================== PROCESSOS (módulo tarefa) =====================
   O administrador cria o processo, escolhe o responsável de cada etapa, cancela e reabre. Quem conclui a etapa é o responsável
   dela, seja qual for o perfil, ou o administrador. Os demais só acrescentam observações e anexos. */
function salvarTarefa_(u, o, ex, todos) {
  const adm = PERM[u.perfil].admin, tec = PERM[u.perfil].tar === true, d0 = o.dados || {}; let d = d0, ant = {};
  if (d0.k === 'modelo' || o.empresa === '*') return salvarModeloProc_(u, o, ex, todos);
  const ger = gereProc_(u); if (!ex && !ger) throw Error('Só o administrador ou a secretária cria processos.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  if (ex) { try { ant = JSON.parse(ex.json || '{}'); } catch (e) { } }
  if (ex && (ant.k === 'modelo' || ant.tipo !== d.tipo)) throw Error('Tipo de processo inválido.');
  const edita = !!ex && ger && !!d.modelo && JSON.stringify(d.modelo) !== JSON.stringify(ant.modelo);   // o administrador mudou as etapas deste processo
  if (d.modelo && (!ex || edita)) { validaModelo_(d.modelo); if (d.tipo === 'pgr') validaPgr_(d.modelo); d.modelo = { nome: String(d.modelo.nome).trim(), etapas: d.modelo.etapas.map(x => ({ k: x.k, nome: String(x.nome).trim() })) }; }
  else if (ex) { if (ant.modelo) d.modelo = ant.modelo; else delete d.modelo; }
  const ks = etapasProc_(edita ? d : ex ? ant : d); if (!ks) throw Error('Tipo de processo inválido.');
  const env = d0.etapas || {}, st = ant.status || 'Em andamento', ult = ks[ks.length - 1];
  if (!adm && !ex) {   // processo novo criado pela secretária: começa sem nada concluído
    d.status = 'Em andamento'; ks.forEach(k => { const e = env[k] || {}; d.etapas[k] = { resp: String(e.resp || ''), dias: e.dias, fim: '', por: '', obs: [], anexos: [] }; });
  } else if (!adm) {   // parte do que está gravado e aceita só o que esta pessoa pode mudar
    if (st !== 'Em andamento') throw Error('Este processo já foi encerrado.');
    const novo = (a, b) => (a || []).concat((Array.isArray(b) ? b : []).slice((a || []).length)), meu = k => respEtapa_(ant, k, u), algum = ks.some(meu), nao = () => { throw Error('Só o responsável pela etapa, ou o administrador, pode concluir.'); };
    const mod = d.modelo; d = JSON.parse(JSON.stringify(ant));
    if (ger) {   // a secretária muda etapas, prazos, responsáveis e início; concluir continua sendo de quem responde pela etapa
      if (edita) d.modelo = mod; if (d0.inicio) d.inicio = d0.inicio; if (d0.tecnico) d.tecnico = String(d0.tecnico);
      ks.forEach(k => { const e = env[k] || {}, x = d.etapas[k] = d.etapas[k] || { resp: '', dias: e.dias, fim: '', por: '', obs: [], anexos: [] }; if (e.dias != null) x.dias = e.dias; if (e.resp) x.resp = String(e.resp); });
    }
    if (ant.tipo === 'pgr') { d.psicoLink = String(d0.psicoLink || ''); if (tec || meu('formcli')) d.token = d0.token; }
    ks.forEach(k => { const e = env[k] || {}, x = d.etapas[k];
      x.obs = novo(x.obs, e.obs); x.anexos = tec && Array.isArray(e.anexos) ? e.anexos : novo(x.anexos, e.anexos); if (tec && e.dias != null) x.dias = e.dias;
      const muda = (e.fim || '') !== (x.fim || '') || (e.ini || '') !== (x.ini || ''), dev = k === 'elab' && ant.tipo === 'pgr' && !e.fim && (e.ini || '') === (x.ini || '') && meu('aprov');   // dev: devolvido por quem aprova
      if (muda) { if (!meu(k) && !dev) nao(); x.fim = e.fim || ''; if (e.ini != null || x.ini) x.ini = e.ini || ''; x.por = x.fim ? u.nome : ''; }
      if (k === 'aprov' && (e.enviada || '') !== (x.enviada || '')) { if (!algum) nao(); x.enviada = e.enviada || ''; x.enviadaPor = x.enviada ? u.nome : ''; } });
    d.status = d0.status === 'Concluída' && d.etapas[ult].fim && meu(ult) ? 'Concluída' : st;
  }
  if (ant.psi) d.psi = ant.psi; else delete d.psi;   // o questionário só muda por psicoGerir
  if (d.psi && !d.psi.fim && ((d.etapas || {}).psico || {}).fim && !((ant.etapas || {}).psico || {}).fim) throw Error('Encerre o questionário antes de confirmar o recebimento.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.inicio || '')) throw Error('Data de início inválida.');
  if (d.tipo === 'pgr' && !/^[A-Za-z0-9]{40,80}$/.test(d.token || '')) throw Error('Código do link inválido.');
  if (d.psicoLink && !/^https:\/\/[^\s"'<>]{4,500}$/.test(d.psicoLink)) throw Error('O link do questionário precisa começar com https://');
  if (d.tipo === 'mod' && !d.modelo) throw Error('Tipo de processo inválido.');
  if (edita) Object.keys(ant.etapas || {}).filter(k => ks.indexOf(k) < 0).forEach(k => { const x = ant.etapas[k] || {}; if (x.fim || (x.obs || []).length || (x.anexos || []).length) throw Error('Não dá para remover uma etapa que já tem conclusão, observação ou anexo.'); delete d.etapas[k]; });
  const et = d.etapas || {}, eq = {}, adms = {}; if (ger) rows_('Usuarios').forEach(x => { if (PERM[x.perfil] && PERM[x.perfil].tar) eq[x.id] = 1; if (x.perfil === 'Administrador') adms[x.id] = 1; });
  ks.forEach(k => {
    if (!et[k] || !/^\d{1,3}$/.test(String(et[k].dias))) throw Error('Informe o prazo de cada etapa.');
    [et[k].ini, et[k].fim].forEach(x => { if (x && !/^\d{4}-\d{2}-\d{2}$/.test(x)) throw Error('Data inválida em uma das etapas.'); });
    if (et[k].ini && et[k].fim && et[k].fim < et[k].ini) throw Error('O término da etapa não pode ser antes do início.');
    if (ger && et[k].resp && !eq[et[k].resp]) throw Error('Responsável inválido em uma das etapas.');
    if (!adm && d.tipo === 'pgr' && k === 'aprov' && et[k].resp && et[k].resp !== (((ant.etapas || {}).aprov || {}).resp || '') && !adms[et[k].resp]) throw Error('A aprovação do PGR precisa ficar com um administrador.');
    if (d.tipo === 'mod' && !ex && !et[k].resp) throw Error('Escolha o responsável de cada etapa.');
    if (adm && (et[k].fim || '') !== (((ant.etapas || {})[k] || {}).fim || '')) et[k].por = et[k].fim ? u.nome : '';
  });
  if (['Em andamento', 'Concluída', 'Cancelada'].indexOf(d.status) < 0) throw Error('Situação inválida.');
  const json = JSON.stringify(d);
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = String(o.empresa); r.modulo = 'tarefa'; r.data = d.inicio; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}
/* Tipos de processo criados pelo administrador (dados.k = 'modelo', empresa '*'). Mudar um tipo não altera os processos já criados */
function validaModelo_(m) {
  const e = m && m.etapas, v = {};
  if (!m || !String(m.nome || '').trim() || String(m.nome).length > 80) throw Error('Informe o nome do processo.');
  if (!Array.isArray(e) || !e.length || e.length > 20) throw Error('Inclua de 1 a 20 etapas.');
  e.forEach(x => { if (!x || !/^[a-z0-9]{2,30}$/.test(x.k || '') || v[x.k] || !String(x.nome || '').trim() || String(x.nome).length > 120) throw Error('Confira o nome de cada etapa.'); v[x.k] = 1; });
}
/* no PGR, estas etapas têm funções próprias do portal: podem mudar de nome, ordem, prazo e responsável, mas não sair; a aprovação é sempre a última */
function validaPgr_(m) {
  const ks = m.etapas.map(x => x.k); if (TAREFAS.pgr.some(k => ks.indexOf(k) < 0)) throw Error('As etapas do portal não podem ser removidas do PGR.');
  if (ks[ks.length - 1] !== 'aprov') throw Error('A aprovação precisa ser a última etapa do PGR.');
}
function salvarModeloProc_(u, o, ex, todos) {
  if (!gereProc_(u)) throw Error('Só o administrador ou a secretária cria tipos de processo.');
  const d = o.dados || {}; if (d.k !== 'modelo' || o.empresa !== '*') throw Error('Tipo de processo inválido.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const pgr = o.id === 'modelo-pgr'; if (pgr !== (d.pgr === true)) throw Error('Tipo de processo inválido.');
  validaModelo_(d); if (pgr) validaPgr_(d); if (d.etapas.some(x => !/^[1-9]\d{0,2}$/.test(String(x.dias)))) throw Error('Informe o prazo de cada etapa.');
  const json = JSON.stringify({ k: 'modelo', pgr: pgr || undefined, nome: String(d.nome).trim(), etapas: d.etapas.map(x => ({ k: x.k, nome: String(x.nome).trim(), dias: +x.dias, resp: String(x.resp || '') })) });
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = '*'; r.modulo = 'tarefa'; r.data = String(o.data || '').slice(0, 10); r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}
/* O que o cliente mandou só pode ser reaberto para ele corrigir; a equipe não altera as respostas */
function reabrirForm_(u, o, ex) {
  if (!ex) throw Error('O cliente ainda não respondeu.');
  if ((o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const d = JSON.parse(ex.json || '{}'); d.status = 'Rascunho'; d.enviadoEm = '';
  ex.json = JSON.stringify(d); ex.atualizado = agora_(); ex.atualizadoPor = u.login; write_('Registros', ex._row, ex);
  return { obj: regPub_(ex) };
}
/* Documentos das etapas: até 10 MB, fora da fila de fotos */
const ANEXOS_ = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
function anexar(token, a) {
  const u = auth_(token); a = a || {};
  if (a.indicador ? (ehCliente_(u) ? empresasDe_(u).indexOf(String(a.indicador)) < 0 : !PERM[u.perfil].lancar) : a.validade ? ehCliente_(u) || !PERM[u.perfil].lancar : a.turma ? PERM[u.perfil].trei !== true : !PERM[u.perfil].tar) throw Error('Sem permissão.');
  const nome = limpaNome_(a.nome), mime = ANEXOS_[(nome.split('.').pop() || '').toLowerCase()], b64 = String(a.b64 || '');
  if (!mime) throw Error('Tipo de arquivo não aceito. Use PDF, Word, Excel, JPG ou PNG.');
  if (!b64 || b64.length > 14000000) throw Error('O arquivo precisa ter até 10 MB.');
  if (a.indicador) {   // arquivo de um treinamento dos dados mensais: pasta da empresa, em Treinamentos informados
    const e = rows_('Empresas').find(x => x.id === String(a.indicador)); if (!e) throw Error('Empresa não encontrada. Sincronize e tente de novo.');
    const ch = 'anx-' + Utilities.getUuid(), aq = subPasta_(subPasta_(pastaMidias_(), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), 'Treinamentos informados').createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, nome));
    lock_(() => append_('Midias', { chave: ch, arquivo: aq.getId(), registro: 'indicador:' + e.id, mime: mime, criado: agora_(), criadoPor: u.login }));
    return { chave: ch, nome: nome, mime: mime };
  }
  if (a.validade) {   // arquivo de um documento do controle de validades: fica na pasta da empresa, em Validades
    const e = rows_('Empresas').find(x => x.id === String(a.validade)); if (!e) throw Error('Empresa não encontrada. Sincronize e tente de novo.');
    const ch = 'anx-' + Utilities.getUuid(), aq = pastaValidades_(e).createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, nome));
    lock_(() => append_('Midias', { chave: ch, arquivo: aq.getId(), registro: 'validade:' + e.id, mime: mime, criado: agora_(), criadoPor: u.login }));
    return { chave: ch, nome: nome, mime: mime };
  }
  const t = rows_('Registros').find(x => (a.turma ? x.id === a.turma && x.modulo === 'treinamento' : x.id === a.tarefa && x.modulo === 'tarefa') && x.excluido !== 'Sim');
  if (!t) throw Error('Registro não encontrado. Sincronize e tente de novo.');
  const chave = 'anx-' + Utilities.getUuid();
  const arq = pastaTarefa_(t).createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, nome));
  lock_(() => append_('Midias', { chave: chave, arquivo: arq.getId(), registro: t.id, mime: mime, criado: agora_(), criadoPor: u.login }));
  return { chave: chave, nome: nome, mime: mime };
}
function baixarAnexo(token, chave) {
  const u = auth_(token), m = rows_('Midias').find(x => x.chave === String(chave));
  if (ehCliente_(u) && !(m && empresasDe_(u).some(e => m.registro === 'indicador:' + e))) throw Error('Sem permissão.');   // o cliente abre só os arquivos dos dados mensais da empresa dele
  if (!m || !/^anx-/.test(m.chave)) throw Error('Arquivo não encontrado.');
  const dono = rows_('Registros').find(x => x.id === m.registro);
  if (!ehCliente_(u) && !PERM[u.perfil][/^(validade|indicador):/.test(m.registro) ? 'lancar' : dono && dono.modulo === 'treinamento' ? 'trei' : 'tar']) throw Error('Sem permissão.');
  const b = blobMidia_(m);
  return { mime: m.mime, b64: Utilities.base64Encode(b.getBytes()) };
}
function pastaValidades_(e) { return subPasta_(subPasta_(pastaMidias_(), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), 'Validades'); }
const nomePastaProc_ = t => { if (t.modulo === 'treinamento') return 'Treinamento'; try { const d = JSON.parse(t.json); return d.tipo === 'mod' ? limpaNome_(d.modelo.nome).slice(0, 40).trim() : 'PGR'; } catch (e) { return 'PGR'; } };
function pastaTarefa_(t) {
  const e = rows_('Empresas').find(x => x.id === t.empresa) || {};
  return subPasta_(subPasta_(pastaMidias_(), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), nomePastaProc_(t) + ' ' + t.data + ' (' + String(t.id).slice(-4) + ')');
}

/* ---------- formulário do cliente, aberto pelo link ---------- */
const MIN_DESC = 120;   // mínimo de caracteres na descrição das atividades de cada função; o formulário usa este mesmo número
const CAMPOS_FORM_ = ['razao', 'cnpj', 'endereco', 'cep', 'telefone', 'email', 'cidade', 'uf', 'responsavel', 'cpf', 'cargo'];
function tarefaDoLink_(t) {
  t = String(t || ''); let r = null, d = {};
  if (/^[A-Za-z0-9]{40,80}$/.test(t)) r = rows_('Registros').find(x => { if (x.modulo !== 'tarefa' || x.excluido === 'Sim' || x.json.indexOf(t) < 0) return false; try { d = JSON.parse(x.json); } catch (e) { return false; } return d.tipo === 'pgr' && d.token === t; });
  if (!r) { Utilities.sleep(600); throw Error('Link inválido ou encerrado. Peça um novo link à Romseg.'); }
  if (d.status !== 'Em andamento') throw Error('Este formulário já foi encerrado. Fale com a Romseg.');
  return { r: r, d: d };
}
function lerForm_(id) {
  const partes = rows_('Registros').filter(x => x.modulo === 'pgrcliente' && x.excluido !== 'Sim' && (x.id === 'pgrc-' + id || x.id.indexOf('pgrc-' + id + '-') === 0)).sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : 1));
  if (!partes.length) return null;
  const d = JSON.parse(partes[0].json); d.funcoes = [].concat.apply([], partes.map(p => JSON.parse(p.json).funcoes || [])); return d;
}
/* uma célula guarda até 50 mil caracteres: listas grandes de funções são divididas em partes */
function gravarForm_(t, d) {
  const partes = [[]]; let tam = 0;
  (d.funcoes || []).forEach(f => { const n = JSON.stringify(f).length; if (tam + n > 35000) { partes.push([]); tam = 0; } partes[partes.length - 1].push(f); tam += n; });
  const regs = rows_('Registros'), agora = agora_(), pre = 'pgrc-' + t.id;
  partes.forEach((fs, i) => {
    const id = i ? pre + '-' + i : pre, ex = regs.find(x => x.id === id);
    const r = ex || { id: id, criado: agora, criadoPor: 'cliente (link)', criadoPorId: '' };
    r.empresa = t.empresa; r.modulo = 'pgrcliente'; r.data = agora.slice(0, 10); r.excluido = ''; r.atualizado = agora; r.atualizadoPor = 'cliente (link)';
    r.json = JSON.stringify(i ? { tarefa: t.id, parte: i, funcoes: fs } : Object.assign({}, d, { tarefa: t.id, funcoes: fs }));
    if (ex) write_('Registros', ex._row, r); else append_('Registros', r);
  });
  regs.filter(x => x.id.indexOf(pre + '-') === 0 && Number(x.id.slice(pre.length + 1)) >= partes.length && x.excluido !== 'Sim').forEach(x => { x.excluido = 'Sim'; x.atualizado = agora; write_('Registros', x._row, x); });
}
function formAbrir(token) {
  const t = tarefaDoLink_(token), e = rows_('Empresas').find(x => x.id === t.r.empresa) || {}, d = lerForm_(t.r.id);
  const out = { empresa: e.fantasia || e.razao || '', psico: { link: t.d.psicoLink || '', q: t.d.psi && !t.d.psi.fim ? t.d.psi.token : '', n: contaPsico_(t.r.id), total: (t.d.psi || {}).total || 0, prazo: (t.d.psi || {}).prazo || '', feito: !!(d && d.psicoEm) || !!t.d.etapas.psico.fim || !!(t.d.psi && t.d.psi.fim) } };
  if ((d && d.status === 'Enviado') || t.d.etapas.formcli.fim) return Object.assign(out, { enviado: true });   // depois de enviado, o link não mostra mais os dados
  const c = {}; CAMPOS_FORM_.forEach(k => c[k] = d ? d[k] || '' : '');
  if (!d || !d.razao) Object.assign(c, { razao: e.razao || '', cnpj: e.cnpj || '', endereco: [e.logradouro, e.numero, e.bairro].filter(String).join(', '), cep: e.cep || '', telefone: e.fone || e.celular || '', email: e.email || '', cidade: e.cidade || '', uf: e.uf || '' });
  return Object.assign(out, { enviado: false, min: MIN_DESC, campos: c, funcoes: d ? d.funcoes : [], temLogo: !!(d && d.logo) });
}
function formSalvar(token, f, enviar) {
  f = f || {};
  return lock_(() => {
    const t = tarefaDoLink_(token), ant = lerForm_(t.r.id) || {};
    if (ant.status === 'Enviado' || t.d.etapas.formcli.fim) throw Error('O formulário já foi enviado. Para corrigir, peça à Romseg para reabrir.');
    const d = { status: 'Rascunho', enviadoEm: '', psicoEm: ant.psicoEm || '', logo: ant.logo || '', logos: ant.logos || 0 };
    CAMPOS_FORM_.forEach(k => d[k] = String((f.campos || {})[k] || '').slice(0, 300).trim());
    d.funcoes = (Array.isArray(f.funcoes) ? f.funcoes : []).slice(0, 300).map(x => ({ setor: String((x || {}).setor || '').slice(0, 120).trim(), funcao: String((x || {}).funcao || '').slice(0, 120).trim(), qtd: String((x || {}).qtd || '').replace(/\D/g, '').slice(0, 5), desc: String((x || {}).desc || '').slice(0, 4000).trim() })).filter(x => x.setor || x.funcao || x.desc);
    if (JSON.stringify(d.funcoes).length > 400000) throw Error('O formulário ficou grande demais. Fale com a Romseg.');
    if (enviar) {
      if (!d.razao || !d.cnpj || !d.responsavel || !d.funcoes.length || d.funcoes.some(x => !x.setor || !x.funcao || !x.qtd || x.desc.length < MIN_DESC)) throw Error('Preencha todos os campos obrigatórios antes de enviar.');
      d.status = 'Enviado'; d.enviadoEm = agora_();
    }
    gravarForm_(t.r, d); if (enviar) log_(null, 'cliente enviou formulário do PGR', t.r.id);
    return { enviado: !!enviar };
  });
}
function formLogo(token, b64) {
  b64 = String(b64 || '');
  if (b64.length > 2000000 || !/^(iVBOR|\/9j\/)[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw Error('Imagem inválida ou muito grande.');
  return lock_(() => {
    const t = tarefaDoLink_(token), d = lerForm_(t.r.id) || { status: 'Rascunho', funcoes: [] }, png = b64.indexOf('iVBOR') === 0;
    if (d.status === 'Enviado' || t.d.etapas.formcli.fim) throw Error('O formulário já foi enviado.');
    if ((d.logos || 0) >= 5) throw Error('Limite de trocas da logomarca atingido. Envie o arquivo à Romseg.');
    const chave = 'anx-' + Utilities.getUuid(), mime = png ? 'image/png' : 'image/jpeg';
    const arq = pastaTarefa_(t.r).createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, 'Logomarca do cliente' + (png ? '.png' : '.jpg')));
    append_('Midias', { chave: chave, arquivo: arq.getId(), registro: t.r.id, mime: mime, criado: agora_(), criadoPor: 'cliente (link)' });
    d.logo = chave; d.logos = (d.logos || 0) + 1; gravarForm_(t.r, d); return true;
  });
}
function formPsico(token) {
  return lock_(() => {
    const t = tarefaDoLink_(token), d = lerForm_(t.r.id) || { status: 'Rascunho', funcoes: [] };
    if (!d.psicoEm) { d.psicoEm = agora_(); gravarForm_(t.r, d); }
    return true;
  });
}

/* ---------- questionário psicossocial dos funcionários ----------
   O funcionário abre pelo link, sem login. A resposta fica na aba "Psico" sem nome, data, hora ou aparelho.
   O portal nunca recebe a resposta de uma pessoa: só a contagem enquanto está aberto e, depois de encerrado, o resultado somado.
   O resultado geral aparece com qualquer número de respostas (há empresas com poucos funcionários). Por função, só com MIN_PSICO respostas ou mais. */
const MIN_PSICO = 5, QTD_PSICO = 31, MAX_PSICO = 5000;
const contaPsico_ = id => Number(PropertiesService.getScriptProperties().getProperty('PSI_' + id)) || 0;
function psiDoLink_(t) {
  t = String(t || ''); let r = null, d = {};
  if (/^[A-Za-z0-9]{40,80}$/.test(t)) r = rows_('Registros').find(x => { if (x.modulo !== 'tarefa' || x.excluido === 'Sim' || x.json.indexOf(t) < 0) return false; try { d = JSON.parse(x.json); } catch (e) { return false; } return !!d.psi && d.psi.token === t; });
  if (!r) { Utilities.sleep(600); throw Error('Link inválido. Peça um novo link à empresa.'); }
  if (d.psi.fim || d.status !== 'Em andamento') throw Error('Este questionário já foi encerrado. Obrigado!');
  return { r: r, d: d };
}
function psicoAbrir(tk) {
  const t = psiDoLink_(tk), e = rows_('Empresas').find(x => x.id === t.r.empresa) || {}, f = lerForm_(t.r.id), vis = {}, l = [];
  ((f && f.funcoes) || []).forEach(x => { const n = String(x.funcao || '').replace(/\s+/g, ' ').trim(), k = normUser_(n); if (n && !vis[k]) { vis[k] = 1; l.push(n); } });
  return { poucos: Number(t.d.psi.total) > 0 && Number(t.d.psi.total) < MIN_PSICO, empresa: e.fantasia || e.razao || '', funcoes: l.sort((a, b) => a.localeCompare(b, 'pt-BR')) };
}
function psicoEnviar(tk, q) {
  q = q || {}; const t = psiDoLink_(tk), v = Array.isArray(q.resp) ? q.resp.map(Number) : [];
  if (!/^[A-Za-z0-9-]{16,60}$/.test(String(q.id || ''))) throw Error('Resposta inválida. Abra o link de novo.');
  if (v.length !== QTD_PSICO || v.some(x => !(x >= 0 && x <= 5 && x === Math.floor(x))) || !v.some(x => x > 0)) throw Error('Responda às perguntas antes de enviar.');
  const lin = { id: q.id, tarefa: t.r.id, funcao: String(q.funcao || '').replace(/\s+/g, ' ').trim().slice(0, 80), tempo: ['1', '2', '3', '4'].indexOf(String(q.tempo)) < 0 ? '' : String(q.tempo), resp: 'r' + v.join(''), coment: String(q.coment || '').trim().slice(0, 1000) };
  return lock_(() => {
    const l = rows_('Psico'), meus = l.filter(x => x.tarefa === t.r.id);
    if (l.some(x => x.id === lin.id)) return true;   // a mesma resposta enviada de novo porque a internet caiu
    if (meus.length >= MAX_PSICO) throw Error('Limite de respostas atingido. Fale com a Romseg.');
    append_('Psico', lin); PropertiesService.getScriptProperties().setProperty('PSI_' + t.r.id, String(meus.length + 1)); return true;
  });
}
/* abre, muda o prazo, encerra e reabre: o administrador, a secretária ou o responsável pela etapa */
function psicoGerir(token, id, acao, o) {
  const u = auth_(token); o = o || {};
  return lock_(() => {
    const r = rows_('Registros').find(x => x.id === String(id) && x.modulo === 'tarefa' && x.excluido !== 'Sim'); let d = {}; try { d = JSON.parse(r.json); } catch (e) { }
    if (!r || d.tipo !== 'pgr') throw Error('Processo não encontrado. Sincronize e tente de novo.');
    if (!PERM[u.perfil].admin && PERM[u.perfil].tar !== 'psico' && !(PERM[u.perfil].tar && respEtapa_(d, 'psico', u))) throw Error('Só a secretária, o responsável pela etapa ou o administrador pode fazer isso.');
    if (d.status !== 'Em andamento') throw Error('Este processo já foi encerrado.');
    if (((d.etapas || {}).psico || {}).fim) throw Error('O recebimento já foi confirmado. Para mudar, retire antes a confirmação.');
    const dia = Utilities.formatDate(new Date(), FUSO, 'yyyy-MM-dd'), prazo = () => { if (!/^\d{4}-\d{2}-\d{2}$/.test(o.prazo || '')) throw Error('Informe o prazo para responder.'); const n = Number(o.total) || 0; if (n < 0 || n > MAX_PSICO || n !== Math.floor(n)) throw Error('Quantidade de funcionários inválida.'); d.psi.prazo = o.prazo; d.psi.total = n; };
    if (acao === 'abrir') { if (d.psi) throw Error('O questionário já foi aberto. Sincronize para ver.'); d.psi = { token: (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''), ini: dia, por: u.nome, fim: '' }; prazo(); }
    else if (!d.psi) throw Error('O questionário ainda não foi aberto.');
    else if (acao === 'alterar') { if (d.psi.fim) throw Error('O questionário já foi encerrado.'); prazo(); }
    else if (acao === 'fechar') { if (!d.psi.fim) { d.psi.fim = dia; d.psi.fimPor = u.nome; } }
    else if (acao === 'reabrir') { d.psi.fim = ''; d.psi.fimPor = ''; prazo(); }
    else throw Error('Operação inválida.');
    r.json = JSON.stringify(d); r.atualizado = agora_(); r.atualizadoPor = u.login; write_('Registros', r._row, r);
    log_(u, 'questionário psicossocial: ' + acao, r.id); return true;
  });
}
function psicoResultado(token, id) {
  const u = auth_(token); if (!PERM[u.perfil].tar) throw Error('Sem permissão.');
  const r = rows_('Registros').find(x => x.id === String(id) && x.modulo === 'tarefa' && x.excluido !== 'Sim'); let d = {}; try { d = JSON.parse(r.json); } catch (e) { }
  if (!d.psi) throw Error('O questionário ainda não foi aberto.');
  if (!d.psi.fim) throw Error('O resultado aparece depois que o questionário for encerrado.');
  const l = rows_('Psico').filter(x => x.tarefa === r.id); if (!l.length) return { n: 0, pouco: true, min: 1 };
  const soma = p => { const c = []; for (let i = 0; i < QTD_PSICO; i++) c.push([0, 0, 0, 0, 0, 0]); p.forEach(x => { for (let i = 0; i < QTD_PSICO; i++) c[i][Number(x.resp[i + 1]) || 0]++; }); return c; };   // c[pergunta][0] = preferiu não responder
  const g = {}; l.forEach(x => { const k = normUser_(x.funcao).replace(/\s+/g, ' ') || '?'; (g[k] = g[k] || { nome: x.funcao || 'Função não informada', l: [] }).l.push(x); });
  // funções com poucas respostas vão juntas; se ainda assim forem poucas, a menor das outras entra no grupo, para não dar para descobrir por subtração
  const fs = Object.keys(g).map(k => g[k]).sort((a, b) => b.l.length - a.l.length), ok = fs.filter(f => f.l.length >= MIN_PSICO); let resto = [].concat.apply([], fs.filter(f => f.l.length < MIN_PSICO).map(f => f.l));
  while (resto.length && resto.length < MIN_PSICO && ok.length) resto = resto.concat(ok.pop().l);
  const saida = ok.map(f => ({ nome: f.nome, n: f.l.length, c: soma(f.l) })); if (resto.length >= MIN_PSICO && ok.length) saida.push({ nome: 'Demais funções', n: resto.length, c: soma(resto) });
  const co = l.map(x => x.coment).filter(String); for (let i = co.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)), t = co[i]; co[i] = co[j]; co[j] = t; }   // fora da ordem de chegada
  return { n: l.length, c: soma(l), funcoes: saida, tempo: ['1', '2', '3', '4', ''].map(k => l.filter(x => x.tempo === k).length), coment: co };
}

/* ---------- mensagens entre duas pessoas da equipe ----------
   Cada pessoa só recebe o que enviou ou o que foi enviado para ela, inclusive o administrador.
   q: { desde, novas: [{ id, para, texto }], lidas: { pessoa: até quando }, apagar: [id] } */
function conversas(token, q) {
  const u = auth_(token); if (ehCliente_(u)) throw Error('Sem permissão.'); q = q || {};
  const pr = PropertiesService.getScriptProperties(), novas = (Array.isArray(q.novas) ? q.novas : []).slice(0, 50), apagar = (Array.isArray(q.apagar) ? q.apagar : []).slice(0, 50).map(String), lidas = q.lidas && typeof q.lidas === 'object' ? q.lidas : {}, desde = String(q.desde || '');
  if (!novas.length && !apagar.length && !Object.keys(lidas).length && desde && (pr.getProperty('MSG_' + u.id) || '') < desde) return { msgs: [], desde: desde, falhas: [] };   // nada novo: nem abre a planilha
  return lock_(() => {
    const l = rows_('Mensagens'), agora = agora_(), falhas = [], mexeu = {}, muda = [], entra = [], us = novas.length ? rows_('Usuarios') : [], mid = novas.some(m => m && m.anexo) ? rows_('Midias') : [];
    novas.forEach(m => {
      const id = String((m || {}).id || ''), t = String((m || {}).texto || '').trim(), p = us.find(x => x.id === String((m || {}).para)); if (l.some(x => x.id === id)) return;   // reenvio: a internet caiu antes da resposta
      const ax = m.anexo ? mid.find(x => x.chave === String(m.anexo.chave) && x.registro === 'msg:' + u.id + ':' + String(m.para)) : null; if (m.anexo && !ax) return falhas.push({ id: id, erro: 'O anexo não chegou ao servidor. Envie de novo.' });
      if (!/^[\w-]{8,60}$/.test(id) || (!t && !ax) || t.length > 2000) return falhas.push({ id: id, erro: 'Mensagem inválida.' });
      if (!p || p.ativo !== 'Sim' || ehCliente_(p) || p.id === u.id) return falhas.push({ id: id, erro: 'Esta pessoa não recebe mais mensagens.' });
      const n = { id: id, de: u.id, para: p.id, texto: t, quando: agora, lida: '', atualizado: agora, anexo: ax ? JSON.stringify({ chave: ax.chave, nome: limpaNome_(m.anexo.nome), mime: ax.mime }) : '' }; entra.push(n); l.push(n); mexeu[u.id] = mexeu[p.id] = 1;
    });
    l.forEach(x => {
      const ate = x.para === u.id && !x.lida && lidas[x.de]; let v = false;
      if (ate && x.quando <= String(ate)) { x.lida = agora; v = true; }
      if (x.de === u.id && (x.texto || x.anexo) && apagar.indexOf(x.id) >= 0) {   // sem texto e sem anexo = apagada para os dois; o arquivo vai para a lixeira do Drive
        if (x.anexo) { try { const c = JSON.parse(x.anexo).chave, f = rows_('Midias').find(y => y.chave === c); if (f) DriveApp.getFileById(f.arquivo).setTrashed(true); } catch (e) { } }
        x.texto = ''; x.anexo = ''; v = true;
      }
      if (v) { x.atualizado = agora; if (x._row) muda.push(x); mexeu[x.de] = mexeu[x.para] = 1; }
    });
    appendMany_('Mensagens', entra); writeMany_('Mensagens', muda); Object.keys(mexeu).forEach(k => pr.setProperty('MSG_' + k, agora));
    const meus = l.filter(x => (x.de === u.id || x.para === u.id) && x.atualizado >= desde).slice(-3000).map(x => ({ id: x.id, de: x.de, para: x.para, texto: x.texto, quando: x.quando, lida: x.lida, anexo: x.anexo ? JSON.parse(x.anexo) : null }));
    return { msgs: meus, desde: new Date(Date.parse(agora) - 2000).toISOString(), falhas: falhas };   // 2 s de folga: o que chegou no mesmo instante vem de novo, sem repetir na tela
  });
}

/* Solicitação para o cronograma. Quem pediu altera ou cancela enquanto está pendente; alocar e recusar, só o administrador. */
function salvarSolicitacao_(u, o, ex, todos) {
  const adm = PERM[u.perfil].admin, dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
  if (!PERM[u.perfil].sol) throw Error('Sem permissão.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const d = o.dados || {}; let ant = {};
  if (ex) { try { ant = JSON.parse(ex.json || '{}'); } catch (e) { } }
  if (ex && !adm && (ex.criadoPorId !== u.id || ant.status !== 'Pendente')) throw Error('Esta solicitação não pode mais ser alterada por você.');
  if (['Visita', 'Treinamento', 'Levantamento de PGR', 'Medições', 'Outro serviço'].indexOf(d.tipo) < 0) throw Error('Tipo de solicitação inválido.');
  if (!dia(d.data) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.hora || '')) throw Error('Informe a data e o horário sugeridos.');
  if ((adm ? ['Pendente', 'Cancelada', 'Alocada', 'Recusada'] : ['Pendente', 'Cancelada']).indexOf(d.status) < 0) throw Error('Só o administrador aloca ou recusa.');
  if (d.status !== (ant.status || 'Pendente')) { d.decididoPor = u.nome; d.decididoEm = agora_(); }
  else { d.decididoPor = ant.decididoPor || ''; d.decididoEm = ant.decididoEm || ''; }
  const json = JSON.stringify(d);
  if (json.length > 20000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = String(o.empresa); r.modulo = 'solicitacao'; r.data = d.data; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}
/* Pendência num cliente. Qualquer técnico conclui a de outro (fica registrado quem e quando);
   mudar o texto, o responsável ou o prazo, ou reabrir, só quem criou, o responsável ou o administrador. */
function salvarPendencia_(u, o, ex, todos) {
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  let d = o.dados || {}, ant = {};
  if (ex) { try { ant = JSON.parse(ex.json || '{}'); } catch (e) { } }
  const dono = !ex || PERM[u.perfil].admin || ex.criadoPorId === u.id || ant.resp === u.id, dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
  if (!dono) {
    if (d.status !== 'Concluída' || ant.status === 'Concluída') throw Error('Só quem abriu, o responsável ou o administrador altera esta pendência.');
    d = Object.assign({}, ant, { status: 'Concluída', concluidaEm: d.concluidaEm, solucao: d.solucao });
  }
  if (ant.tarefa) { d.tarefa = ant.tarefa; d.etapa = ant.etapa; }
  if (!String(d.texto || '').trim()) throw Error('Descreva a pendência.');
  if (d.prazo && !dia(d.prazo)) throw Error('Prazo inválido.');
  if (d.status === 'Concluída') {
    if (ant.status === 'Concluída') { d.concluidaPor = ant.concluidaPor; d.concluidaPorId = ant.concluidaPorId; d.concluidaEm = ant.concluidaEm; }
    else { d.concluidaPor = u.nome; d.concluidaPorId = u.id; if (!dia(d.concluidaEm)) d.concluidaEm = agora_().slice(0, 10); }
  } else { d.status = 'Aberta'; d.concluidaPor = ''; d.concluidaPorId = ''; d.concluidaEm = ''; d.solucao = ''; }
  const json = JSON.stringify(d);
  if (json.length > 20000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = String(o.empresa); r.modulo = 'pendencia'; r.data = String(d.prazo || ''); r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}
/* Controle interno da Romseg: só administrador e secretária */
function salvarInterno_(u, o, ex, todos) {
  const d = o.dados || {};
  if (!PERM[u.perfil].interno) throw Error('Sem permissão.');
  if (['aso', 'equip', 'contrato', 'treino'].indexOf(d.tipo) < 0) throw Error('Tipo inválido.');
  if (!String(d.nome || '').trim()) throw Error('Informe o nome.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '') || (d.vencimento && !/^\d{4}-\d{2}-\d{2}$/.test(d.vencimento))) throw Error('Data inválida.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const json = JSON.stringify(d);
  if (json.length > 20000) throw Error('Registro grande demais. Reduza os textos.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = '*'; r.modulo = 'interno'; r.data = d.vencimento || ''; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* Número do RIO: sequência por empresa e por ano (001/2026), dado pelo servidor
   na sincronização – assim dois técnicos offline nunca geram o mesmo número. */
function numeraRio_(o, ex, todos) {
  if (ex) {
    let d0 = {}; try { d0 = JSON.parse(ex.json || '{}'); } catch (e) { }
    o.dados.num = d0.num; o.dados.ano = d0.ano;
    if (d0.num) return;
  }
  const ano = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy'));
  let max = 0;
  todos.forEach(x => {
    if (x.modulo !== 'rio' || x.empresa !== String(o.empresa) || x.id === o.id) return;
    try { const j = JSON.parse(x.json); if (Number(j.ano) === ano) max = Math.max(max, Number(j.num) || 0); } catch (e) { }
  });
  o.dados.num = max + 1; o.dados.ano = ano;
}

/* ===================== FOTOS E ASSINATURAS (pasta no Drive) ===================== */
function subPasta_(pai, nome) { const it = pai.getFoldersByName(nome); return it.hasNext() ? it.next() : pai.createFolder(nome); }
function limpaNome_(t) { return String(t || '').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Sem nome'; }
function moverPara_(arq, pasta) { try { const pais = arq.getParents(); if (!pais.hasNext() || pais.next().getId() !== pasta.getId()) arq.moveTo(pasta); } catch (e) { } }
/* Pasta principal "Portal ROMSEG" no Drive: banco de dados, servidor e fotos ficam juntos */
function pastaRaiz_() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('PASTA_RAIZ');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  const f = DriveApp.createFolder('Portal ROMSEG');
  p.setProperty('PASTA_RAIZ', f.getId());
  return f;
}
function pastaMidias_() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('PASTA_MIDIAS');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  const f = pastaRaiz_().createFolder('Fotos e assinaturas');
  p.setProperty('PASTA_MIDIAS', f.getId());
  return f;
}
/* Coloca as fotos e assinaturas de um RIO em: Fotos e assinaturas / EMPRESA (cód.) / RIO 001-2026
   e renomeia: "RIO 001-2026 - Foto 01.jpg", "RIO 001-2026 - Assinatura CIPA.png" */
const COM_NOMES = { tec: 'Técnico de segurança', cipa: 'CIPA', lider: 'Líder', colab: 'Colaborador' };
function organizarMidiasRio_(r, d, empresas, mapa) {
  if (!d || !d.num) return;
  const itens = [];
  (d.fotos || []).forEach((k, i) => itens.push([k, 'Foto ' + String(i + 1).padStart(2, '0')]));
  Object.keys(COM_NOMES).forEach(k => { const a = d.com && d.com[k] && d.com[k].ass; if (a) itens.push([a, 'Assinatura ' + COM_NOMES[k]]); });
  if (!itens.length) return;
  empresas = empresas || rows_('Empresas');
  if (!mapa) { mapa = {}; rows_('Midias').forEach(x => mapa[x.chave] = x); }
  const e = empresas.find(x => x.id === r.empresa) || {};
  const ident = 'RIO ' + String(d.num).padStart(3, '0') + '-' + d.ano;
  const pasta = subPasta_(subPasta_(pastaMidias_(), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), ident);
  itens.forEach(([k, rot]) => {
    const m = mapa[k]; if (!m) return;
    try {
      const arq = DriveApp.getFileById(m.arquivo), nome = ident + ' - ' + rot + (m.mime === 'image/png' ? '.png' : '.jpg');
      if (arq.getName() !== nome) arq.setName(nome);
      moverPara_(arq, pasta);
    } catch (err) { }
  });
}
/* Também atende as auditorias: "Auditoria 2026-12-15 - Ocorrência 02.jpg"
   Anexos de uma inspeção: Fotos e assinaturas / EMPRESA (cód.) / Inspeção 2026-12-15 (id)
   e renomeia: "Inspeção 2026-12-15 - Item 02.jpg" */
function organizarMidiasInsp_(r, d, empresas, mapa) {
  const itens = [];
  Object.keys((d && d.resp) || {}).forEach(n => { const a = d.resp[n].anexo; if (a && a.chave) itens.push([a.chave, 'Item ' + String(a.item || n).padStart(2, '0')]); });
  if (r.modulo === 'extintor') ((d && d.itens) || []).forEach(x => { if (x.foto) itens.push([x.foto, limpaNome_((x.te || '') + ' ' + (x.numero || '') + ' ' + x.data)]); });
  if (r.modulo === 'comportamental') ((d && d.itens) || []).forEach((x, i) => { if (x.foto) itens.push([x.foto, 'Desvio ' + String(i + 1).padStart(2, '0')]); });
  if (r.modulo === 'auditoria') ((d && d.itens) || []).forEach((x, i) => { if (x.foto) itens.push([x.foto, 'Ocorrência ' + String(i + 1).padStart(2, '0')]); });
  if (!itens.length) return;
  empresas = empresas || rows_('Empresas');
  if (!mapa) { mapa = {}; rows_('Midias').forEach(x => mapa[x.chave] = x); }
  const e = empresas.find(x => x.id === r.empresa) || {};
  const ident = (r.modulo === 'extintor' ? 'Extintores ' : r.modulo === 'comportamental' ? 'Auditoria comportamental ' : r.modulo === 'auditoria' ? 'Auditoria ' : 'Inspeção ') + String(d.data || d.mes || '').slice(0, 10);
  const pasta = subPasta_(subPasta_(pastaMidias_(), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), ident + ' (' + String(r.id).slice(-4) + ')');
  itens.forEach(([k, rot]) => {
    const m = mapa[k]; if (!m) return;
    try {
      const arq = DriveApp.getFileById(m.arquivo), nome = ident + ' - ' + rot + (EXT_[m.mime] || '');
      if (arq.getName() !== nome) arq.setName(nome);
      moverPara_(arq, pasta);
    } catch (err) { }
  });
}
/* Fotos dos treinamentos dos dados mensais: Fotos e assinaturas / EMPRESA (cód.) / Treinamentos informados
   e renomeia: "2026-12 - NR-35 Trabalho em altura - Foto 01.jpg". Só mexe em foto enviada por este mesmo lançamento */
function organizarMidiasTreino_(r, d, empresas, mapa) {
  const itens = ((d && d.treinos) || []).map((x, i) => [x.foto, limpaNome_(x.nome).slice(0, 60).trim() + ' - Foto ' + String(i + 1).padStart(2, '0')]).filter(x => x[0]);
  if (!itens.length) return;
  empresas = empresas || rows_('Empresas');
  if (!mapa) { mapa = {}; rows_('Midias').forEach(x => mapa[x.chave] = x); }
  const e = empresas.find(x => x.id === r.empresa) || {};
  const pasta = subPasta_(subPasta_(pastaMidias_(), limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), 'Treinamentos informados');
  itens.forEach(([k, rot]) => {
    const m = mapa[k]; if (!m || m.registro !== r.id) return;
    try {
      const arq = DriveApp.getFileById(m.arquivo), nome = String(d.mes) + ' - ' + rot + (EXT_[m.mime] || '');
      if (arq.getName() !== nome) arq.setName(nome);
      moverPara_(arq, pasta);
    } catch (err) { }
  });
}
/* Rode uma vez pelo editor para organizar tudo o que já existe no Drive */
function organizarDrive() {
  const raiz = pastaRaiz_();
  moverPara_(DriveApp.getFileById(db_().getId()), raiz);
  try { moverPara_(DriveApp.getFileById(ScriptApp.getScriptId()), raiz); } catch (e) { }
  const fm = pastaMidias_();
  try { const pais = fm.getParents(); if (!pais.hasNext() || pais.next().getId() !== raiz.getId()) fm.moveTo(raiz); } catch (e) { }
  if (fm.getName() !== 'Fotos e assinaturas') fm.setName('Fotos e assinaturas');
  const empresas = rows_('Empresas'), mapa = {}; rows_('Midias').forEach(x => mapa[x.chave] = x);
  let n = 0;
  rows_('Registros').forEach(r => {
    if (r.excluido === 'Sim') return;
    if (r.modulo === 'inspecao' || r.modulo === 'auditoria' || r.modulo === 'comportamental' || r.modulo === 'extintor') { try { organizarMidiasInsp_(r, JSON.parse(r.json || '{}'), empresas, mapa); n++; } catch (e) { } return; }
    if (r.modulo === 'indicador') { try { organizarMidiasTreino_(r, JSON.parse(r.json || '{}'), empresas, mapa); } catch (e) { } return; }
    if (r.modulo !== 'rio') return;
    try { organizarMidiasRio_(r, JSON.parse(r.json || '{}'), empresas, mapa); n++; } catch (e) { }
  });
  Logger.log('Drive organizado: ' + n + ' RIO(s). Pasta: ' + raiz.getUrl());
}
const MIME_CAMP_ = { jpg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
const EXT_ = { 'image/png': '.png', 'image/jpeg': '.jpg', 'application/pdf': '.pdf' };
function salvarMidia_(u, op) {
  if (ehCliente_(u) && (['image/jpeg', 'image/png'].indexOf(op.mime) < 0 || !midiaDoCliente_(u, op.registro))) throw Error('Sem permissão.');
  const chave = String(op.chave || ''), b64 = String(op.b64 || ''), mime = String(op.mime || '');
  if (!/^[\w-]{8,80}$/.test(chave) || /^contrato/.test(String(op.registro || ''))) throw Error('Foto com identificador inválido.');
  const msg = /^msg:/.test(String(op.registro || ''));   // anexo de mensagem: 'msg:quem enviou:quem recebe'
  if (msg && String(op.registro).split(':')[1] !== u.id) throw Error('Sem permissão.');
  const camp = /^campanha:/.test(String(op.registro || ''));   // material de divulgação das campanhas
  if (camp && PERM[u.perfil].trei !== true) throw Error('Sem permissão.');
  if ((camp ? Object.keys(MIME_CAMP_).map(k => MIME_CAMP_[k]) : msg ? Object.keys(ANEXOS_).map(k => ANEXOS_[k]) : ['image/jpeg', 'image/png', 'application/pdf']).indexOf(mime) < 0) throw Error('Tipo de arquivo não aceito.');
  const vis = /^(visita|dds|plano):/.test(String(op.registro || ''));   // foto ou PDF da visita técnica, do DDS ou da ação do plano: PDF de até 10 MB
  if (b64.length > (msg || camp || (vis && mime === 'application/pdf') ? 14000000 : 700000) || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw Error('Arquivo inválido ou muito grande.');
  if (rows_('Midias').some(x => x.chave === chave)) return {};          // já recebida (reenvio)
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, (vis || msg || camp) && op.nome ? limpaNome_(op.nome) : chave + (EXT_[mime] || ''));
  let pasta = pastaMidias_(); if (vis) { const e = rows_('Empresas').find(x => x.id === String(op.registro).split(':')[1]); if (e) pasta = subPasta_(subPasta_(pasta, limpaNome_((e.fantasia || e.razao || 'Sem empresa') + (e.codigo ? ' (cód. ' + e.codigo + ')' : ''))), /^dds:/.test(op.registro) ? 'DDS e campanhas' : /^plano:/.test(op.registro) ? 'Plano de ação' : 'Visitas'); }
  if (msg) pasta = subPasta_(pasta, 'Mensagens');
  if (camp) pasta = subPasta_(pasta, 'Campanhas');
  const arq = pasta.createFile(blob);
  append_('Midias', { chave: chave, arquivo: arq.getId(), registro: String(op.registro || ''), mime: mime, criado: agora_(), criadoPor: u.login });
  return {};
}
function midias(token, chaves) {
  const u = auth_(token);
  if (!Array.isArray(chaves)) return {};
  const mapa = {}; rows_('Midias').forEach(x => mapa[x.chave] = x);
  const pat = {}; if (ehCliente_(u)) { const cli = usuariosCliente_(); rows_('Registros').forEach(x => { if (x.excluido !== 'Sim' && vePatrulha_(u, x, cli)) pat[x.id] = 1; }); }   // patrulhas da Romseg que o cliente pode ver
  const out = {};
  chaves.slice(0, 20).forEach(k => {
    const m = mapa[k]; if (!m || (ehCliente_(u) && !pat[m.registro] && !midiaDoCliente_(u, m.registro) && m.registro !== 'assinatura:' + u.id)) return;
    if (/^msg:/.test(m.registro) && m.registro.split(':').indexOf(u.id) < 1) return;   // anexo de mensagem: só para quem enviou e quem recebeu
    if (/^contrato/.test(m.registro)) return;   // contrato de cliente: só por baixarContrato, para o administrador
    if (/^assinatura:/.test(m.registro) && m.registro !== 'assinatura:' + u.id) return;   // assinatura: só para o dono
    try { out[k] = { mime: m.mime, b64: Utilities.base64Encode(blobMidia_(m).getBytes()) }; } catch (e) { }
  });
  return out;
}

/* ===================== CONFIGURAÇÕES ===================== */
function cfg_() { const c = Object.assign({}, CONFIG_PADRAO); rows_('Config').forEach(r => c[r.chave] = r.valor); return c; }
function salvarConfig(token, c) {
  const adm = auth_(token, true);
  return lock_(() => {
    Object.keys(CONFIG_PADRAO).forEach(k => {
      if (!c || c[k] == null) return;
      const v = String(c[k]).slice(0, k === 'validade_docs' ? 20000 : 200), r = rows_('Config').find(x => x.chave === k);
      if (r) write_('Config', r._row, { chave: k, valor: v }); else append_('Config', { chave: k, valor: v });
    });
    log_(adm, 'configurações', JSON.stringify(c));
    return cfg_();
  });
}

/* Cronograma: só o administrador monta; a secretária consulta; a técnica altera as visitas dela (ex.: marca realizada) */
function salvarAgenda_(u, o, ex, todos) {
  const pa = PERM[u.perfil].agenda, d = o.dados || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) throw Error('Visita sem data.');
  let dono = '';
  if (ex) { try { dono = JSON.parse(ex.json || '{}').tecnico; } catch (e) { } }
  const permitido = pa === true || (pa === 'atribuidas' && d.tecnico === u.id && (!ex || dono === u.id));
  if (!permitido) throw Error('Sem permissão para alterar o cronograma.');
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const json = JSON.stringify(d);
  if (json.length > 20000) throw Error('Visita com texto grande demais.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = '*'; r.modulo = 'agenda'; r.data = d.data; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

/* Validação da semana: o administrador envia (env) e libera (lib); a secretária só valida (ok) ou devolve com recado (dev) a semana que recebeu */
function salvarSemana_(u, o, ex, todos) {
  const adm = PERM[u.perfil].agenda === true, d = o.dados || {}, seg = String(d.seg || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(seg) || new Date(seg + 'T12:00:00Z').getUTCDay() !== 1 || o.id !== 'sem-' + seg) throw Error('Semana inválida.');
  let a = null; if (ex) { try { a = JSON.parse(ex.json || '{}'); } catch (e) { a = {}; } }
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  const marca = String(d.marca || '').slice(0, 40); let n;
  if (adm) {
    if (['env', 'lib'].indexOf(d.st) < 0) throw Error('Situação inválida.');
    n = { seg: seg, st: d.st, marca: marca, recado: '', valPor: '', valEm: '', envEm: d.st === 'env' ? agora_() : String((a || {}).envEm || '') };
  } else {
    if (!a || ex.excluido === 'Sim' || ['env', 'ok', 'dev'].indexOf(a.st) < 0) throw Error('Esta semana não está para validar.');
    if (['ok', 'dev'].indexOf(d.st) < 0) throw Error('Sem permissão para alterar o cronograma.');
    const rec = d.st === 'dev' ? String(d.recado || '').trim().slice(0, 600) : '';
    if (d.st === 'dev' && !rec) throw Error('Escreva o que precisa mudar.');
    n = { seg: seg, st: d.st, marca: marca, recado: rec, valPor: u.nome, valEm: agora_(), envEm: a.envEm || '' };
  }
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id };
  r.excluido = ''; r.empresa = '*'; r.modulo = 'semana'; r.data = seg; r.json = JSON.stringify(n); r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}
/* Limpa o cronograma cadastrado (administrador, em Administração › Limpar cronograma).
   modo: 'tudo' ou 'previstas' (mantém o que já foi confirmado). Antes, guarda uma cópia do banco em Portal ROMSEG / Backups.
   As linhas não somem da planilha: ficam marcadas como excluídas, e cada aparelho as retira na sincronização seguinte. */
function limparCronograma(token, modo, hist, inicio) {   // hist: apaga também as últimas visitas trazidas da planilha; inicio: data em que a contagem recomeça
  const adm = auth_(token, true);
  if (['tudo', 'previstas'].indexOf(modo) < 0 || (inicio && !/^\d{4}-\d{2}-\d{2}$/.test(inicio))) throw Error('Opção inválida.');
  return lock_(() => {
    const quando = agora_(), prevista = r => { try { const s = JSON.parse(r.json || '{}').status; return !s || s === 'Prevista'; } catch (e) { return true; } };
    const alvo = rows_('Registros').filter(r => (r.modulo === 'agenda' || r.modulo === 'semana') && r.excluido !== 'Sim' && (modo === 'tudo' || prevista(r)));
    const emps = hist ? rows_('Empresas').filter(e => e.histVisitas) : [];
    if (!alvo.length && !emps.length && !inicio) return { agenda: 0, hist: 0 };
    const copia = db_().copy('Portal ROMSEG – Antes de limpar o cronograma ' + Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd HH'h'mm"));   // se falhar aqui, nada é apagado
    DriveApp.getFileById(copia.getId()).moveTo(subPasta_(pastaRaiz_(), 'Backups'));
    const s = copia.getSheetByName('Sessoes'); if (s && s.getLastRow() > 1) s.getRange(2, 1, s.getLastRow() - 1, ABAS.Sessoes.length).clearContent();
    alvo.forEach(r => { r.excluido = 'Sim'; r.atualizado = quando; r.atualizadoPor = adm.login; });
    writeMany_('Registros', alvo);
    emps.forEach(e => { e.histVisitas = ''; e.atualizado = quando; e.atualizadoPor = adm.login; }); writeMany_('Empresas', emps);
    if (inicio) { const c = rows_('Config').find(x => x.chave === 'visitas_inicio'), v = { chave: 'visitas_inicio', valor: inicio }; if (c) write_('Config', c._row, v); else append_('Config', v); }
    log_(adm, 'limpou o cronograma', alvo.length + ' lançamentos (' + modo + '), histórico de ' + emps.length + ' empresas, início ' + (inicio || '-'));
    return { agenda: alvo.filter(r => r.modulo === 'agenda').length, hist: emps.length };
  });
}
/* Empresa Teste: passa para um técnico (o técnico teste) o que está com os outros técnicos e com a secretária, para ninguém ficar com pendência de teste.
   Só vale para empresa cujo nome começa com "Empresa Teste". Não mexe no que está com administrador, em inspeção ou patrulha já finalizada, nem em assinatura.
   aplicar = false só conta o que mudaria. Antes de mudar, guarda uma cópia do banco. */
function passarTeste(token, emp, para, aplicar) {
  const adm = auth_(token, true); emp = String(emp);
  const nmz = t => normUser_(t).replace(/\s+/g, ' ').trim();
  const fazer = () => {
    const e = rows_('Empresas').find(x => x.id === emp); if (!e || ![e.fantasia, e.razao].some(x => /^empresa teste\b/.test(nmz(x)))) throw Error('Esta função só vale para a Empresa Teste.');
    const us = rows_('Usuarios'), p = us.find(x => x.id === String(para)); if (!p || p.ativo !== 'Sim' || p.perfil !== 'Técnico') throw Error('Escolha um técnico ativo.');
    const sai = us.filter(x => x.id !== p.id && (x.perfil === 'Técnico' || x.perfil === 'Secretária')), ids = {}, nomes = {}; sai.forEach(x => { ids[x.id] = 1; if (nmz(x.nome)) nomes[nmz(x.nome)] = 1; });
    us.forEach(x => { if (!ids[x.id]) delete nomes[nmz(x.nome)]; });   // nome igual ao de administrador ou cliente: não troca
    const quando = agora_(), alvo = [], n = {}, conta = k => { n[k] = (n[k] || 0) + 1; }; let mistas = 0;
    const LISTA = { rio: 'plano', auditoria: 'itens', comportamental: 'itens', extintor: 'itens', cipa: 'deliberacoes' }, ROT = { rio: 'RIO', auditoria: 'Olhar Seguro', comportamental: 'Auditorias comportamentais', extintor: 'Extintores', cipa: 'CIPA', plano: 'Ações do plano', tarefa: 'Processos', pendencia: 'Pendências', solicitacao: 'Solicitações', inspecao: 'Inspeções', agenda: 'Visitas no cronograma', servico: 'Serviços no cronograma' };
    rows_('Registros').forEach(r => {
      if (r.excluido === 'Sim' || !ROT[r.modulo] || (r.empresa !== emp && r.modulo !== 'agenda' && r.modulo !== 'servico')) return;
      let d; try { d = JSON.parse(r.json || '{}'); } catch (x) { return; } let mudou = false;
      const id = (o, c) => { if (o && ids[o[c]]) { o[c] = p.id; mudou = true; } }, nome = (o, c) => { if (o && nomes[nmz(o[c])]) { o[c] = p.nome; mudou = true; } };
      if (r.modulo === 'agenda') { const es = d.empresas || []; if (es.indexOf(emp) < 0 || !ids[d.tecnico]) return; if (es.some(x => x !== emp)) { mistas++; return; } id(d, 'tecnico'); }
      else if (r.modulo === 'servico') { if (d.empresa !== emp || !Array.isArray(d.equipe)) return; d.equipe.forEach(x => id(x, 'u')); if (mudou) { let ja = false; d.equipe = d.equipe.filter(x => x.u !== p.id || (!ja && (ja = true))); } }
      else {
        if (r.modulo === 'plano') nome(d, 'responsavel');
        if (LISTA[r.modulo] && Array.isArray(d[LISTA[r.modulo]])) d[LISTA[r.modulo]].forEach(x => nome(x, 'resp'));
        if (r.modulo === 'pendencia') id(d, 'resp');
        if (r.modulo === 'tarefa') { id(d, 'tecnico'); Object.keys(d.etapas || {}).forEach(k => id(d.etapas[k], 'resp')); }
        // quem abriu: é ele que recebe o aviso do que ficou em aberto
        if (ids[r.criadoPorId] && (['rio', 'cipa', 'pendencia', 'solicitacao', 'plano'].indexOf(r.modulo) >= 0 || ((r.modulo === 'inspecao' || r.modulo === 'auditoria') && d.status !== 'Finalizada'))) { r.criadoPorId = p.id; r.criadoPor = p.login; mudou = true; }
      }
      if (!mudou) return;
      const j = JSON.stringify(d); if (j.length > 49000) return; r.json = j; r.atualizado = quando; r.atualizadoPor = adm.login; alvo.push(r); conta(ROT[r.modulo]);
    });
    const resp = !!ids[e.tecnicoResp]; if (resp) conta('Técnica responsável pela empresa');
    const out = { total: alvo.length + (resp ? 1 : 0), itens: Object.keys(n).sort().map(k => [k, n[k]]), mistas: mistas, para: p.nome };
    if (!aplicar || !out.total) return out;
    const copia = db_().copy('Portal ROMSEG – Antes de passar a Empresa Teste ' + Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd HH'h'mm"));   // se falhar aqui, nada muda
    DriveApp.getFileById(copia.getId()).moveTo(subPasta_(pastaRaiz_(), 'Backups'));
    const s = copia.getSheetByName('Sessoes'); if (s && s.getLastRow() > 1) s.getRange(2, 1, s.getLastRow() - 1, ABAS.Sessoes.length).clearContent();
    writeMany_('Registros', alvo);
    if (resp) { e.tecnicoResp = p.id; e.atualizado = quando; e.atualizadoPor = adm.login; write_('Empresas', e._row, e); }
    log_(adm, 'passou a Empresa Teste', out.total + ' itens para ' + p.nome);
    return out;
  };
  return lock_(fazer);
}
/* Tipo de atendimento e frequência de várias empresas de uma vez (tela Todas as empresas) */
const ATENDIMENTOS = { 'Consultoria': ['Diária', 'Semanal', 'Quinzenal', 'Mensal', 'Bimestral'], 'GRO': ['Trimestral', 'Semestral'], 'Serviço pontual': [''] };
function salvarAtendimentos(token, lista) {
  const adm = auth_(token, true);
  if (!Array.isArray(lista) || !lista.length || lista.length > 5000) throw Error('Nada para salvar.');
  return lock_(() => {
    const n = {}, quando = agora_(); lista.forEach(x => { const t = String(x.tipoCliente || ''), p = String(x.periodicidade || ''); if (t && (!ATENDIMENTOS[t] || ATENDIMENTOS[t].indexOf(p) < 0)) throw Error('Tipo ou frequência inválidos.'); n[String(x.id)] = [t, p.slice(0, 30)]; });
    const l = rows_('Empresas').filter(e => n[e.id]); l.forEach(e => { e.tipoCliente = n[e.id][0]; e.periodicidade = n[e.id][1]; e.atualizado = quando; e.atualizadoPor = adm.login; });
    writeMany_('Empresas', l); log_(adm, 'ajustou atendimentos', l.length + ' empresas'); return l.length;
  });
}

/* Serviços gerais: só o administrador monta. Quem está escalado apenas confirma se o serviço foi realizado. */
function salvarServico_(u, o, ex, todos) {
  let d = o.dados || {}, ant = {}; const dia = x => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
  if (ex) { try { ant = JSON.parse(ex.json || '{}'); } catch (e) { } }
  if (PERM[u.perfil].agenda !== true) {
    const meu = ex && (ant.equipe || []).some(p => { if (p.u) return p.u === u.id; if (!p.i) return false; const i = todos.find(x => x.id === p.i && x.modulo === 'treinamento'); try { return !!i && JSON.parse(i.json || '{}').usuario === u.id; } catch (e) { return false; } });
    if (!meu || ant.status === 'Cancelado' || ['Realizado', 'Não realizado'].indexOf(d.status) < 0) throw Error('Sem permissão para alterar o cronograma de serviços.');
    d = Object.assign({}, ant, { status: d.status, motivo: String(d.motivo || '').slice(0, 300), confirmadoPor: u.nome, confirmadoEm: agora_().slice(0, 10) });
  }
  if (ex && (o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  if (!d.empresa || !String(d.servico || '').trim()) throw Error('Informe a empresa e o serviço.');
  if (!dia(d.data) || (d.dataFim && (!dia(d.dataFim) || d.dataFim < d.data))) throw Error('Data do serviço inválida.');
  if (!Array.isArray(d.equipe) || !d.equipe.length || d.equipe.some(p => !p || !(p.u || p.i || String(p.n || '').trim()))) throw Error('Inclua pelo menos uma pessoa no serviço.');
  if (['Previsto', 'Realizado', 'Não realizado', 'Cancelado'].indexOf(d.status) < 0) throw Error('Situação inválida.');
  const json = JSON.stringify(d); if (json.length > 20000) throw Error('Serviço com texto grande demais.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, criadoPorId: u.id, excluido: '' };
  r.empresa = '*'; r.modulo = 'servico'; r.data = d.data; r.json = json; r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}
function excluirRegistro_(u, id, todos) {
  const ex = todos.find(x => x.id === id);
  const minhaAud = !!ex && (ex.modulo === 'auditoria' || ex.modulo === 'comportamental') && !!u.id && ex.criadoPorId === u.id;   // auditoria de segurança: quem criou exclui, em qualquer perfil
  if (ehCliente_(u) && !(minhaAud && empresasDe_(u).indexOf(ex.empresa) >= 0)) throw Error('Sem permissão para excluir.');
  if (!ex) return { obj: null };
  const lancTr = ex.modulo === 'treinamento' && PERM[u.perfil].trei && /"k":"hist"/.test(ex.json);   // treinamento já realizado, lançado dentro da empresa
  const cursoTr = ex.modulo === 'treinamento' && PERM[u.perfil].trei === true && /"k":"curso"/.test(ex.json);   // a secretária também exclui curso do cadastro
  const turmaTr = ex.modulo === 'treinamento' && PERM[u.perfil].trei === true && /"k":"turma"/.test(ex.json);   // e turma de treinamento
  if (!(PERM[u.perfil].excluir || minhaAud || lancTr || cursoTr || turmaTr || (ex.modulo === 'agenda' && PERM[u.perfil].agenda === true) || (ex.modulo === 'interno' && PERM[u.perfil].interno) || (ex.modulo === 'campanha' && PERM[u.perfil].trei === true) || (ex.modulo === 'riorasc' && ex.criadoPorId === u.id) || ((ex.modulo === 'pgrcampo' || ex.modulo === 'pgrentrev') && PERM[u.perfil].tar === true && ex.criadoPorId === u.id))) throw Error('Sem permissão para excluir.');
  ex.excluido = 'Sim'; ex.atualizado = agora_(); ex.atualizadoPor = u.login;
  write_('Registros', ex._row, ex);
  log_(u, 'excluiu registro', ex.modulo + ' ' + id);
  return { obj: regPub_(ex) };
}

/* ===================== SINCRONIZAÇÃO =====================
   O aparelho manda a fila de alterações feitas (online ou offline) e a
   data da última sincronização; recebe o resultado de cada alteração
   e tudo o que mudou no servidor desde então. */
/* RIOs da empresa para o cliente conferir nos dados mensais: só número, data, tipo e área (sem nome nem descrição) */
function riosCliente_(todos, minhas) {
  return todos.filter(x => x.modulo === 'rio' && x.excluido !== 'Sim' && minhas.indexOf(x.empresa) >= 0).map(x => {
    let d = {}; try { d = JSON.parse(x.json || '{}'); } catch (e) { }
    return { empresa: x.empresa, num: d.num || null, ano: d.ano || null, data: String(d.data || ''), tipoOcorr: d.tipoOcorr || '', tipoAcid: d.tipoAcid || [], classif: d.classif || '', area: String(d.area || '').slice(0, 80) };
  });
}
function sincronizar(token, req) {
  const u = auth_(token);
  req = req || {};
  const saida = lock_(() => {
    const se = rows_('Sessoes').find(s => s.token === token), fim = new Date(Date.now() + DIAS_SESSAO * 864e5).toISOString();
    if (se && Date.parse(fim) - Date.parse(se.expira) > 2 * 864e5) { se.expira = fim; write_('Sessoes', se._row, se); }   // quem usa continua conectado
    // depois de uma limpeza, o aparelho apaga a cópia local antes de enviar ou receber qualquer coisa
    const limpeza = PropertiesService.getScriptProperties().getProperty('LIMPEZA') || '';
    if (limpeza && req.limpeza === undefined) throw Error('Há uma versão nova do portal. Recarregue a página para atualizar.');
    if (limpeza && req.limpeza !== limpeza) return { limpar: limpeza };
    const ops = Array.isArray(req.ops) ? req.ops.slice(0, 200) : [];
    if (ops.some(o => o.tipo === 'midia')) pastaMidias_();
    const todos = rows_('Registros');
    const resultados = ops.map(op => {
      try {
        let r;
        if (op.tipo === 'registro') r = salvarRegistro_(u, op.obj || {}, todos);
        else if (op.tipo === 'excluir') r = excluirRegistro_(u, op.id, todos);
        else if (op.tipo === 'midia') r = salvarMidia_(u, op);
        else if (op.tipo === 'empresa') r = { empresa: salvarEmpresa_(u, op.obj || {}) };
        else throw Error('Operação desconhecida.');
        return Object.assign({ opId: op.opId, ok: true }, r);
      } catch (e) {
        return { opId: op.opId, ok: false, erro: String(e.message || e) };
      }
    });
    const agora = agora_(), desde = String(req.desde || '');
    const novos = x => !desde || x.atualizado > desde;
    if (ehCliente_(u)) {   // o cliente recebe só a empresa dele: dados mensais, auditorias comportamentais e extintores
      const minhas = empresasDe_(u), cli = usuariosCliente_(), dele = x => minhas.indexOf(x.empresa) >= 0 && (['indicador', 'comportamental', 'extintor', 'funcionarios'].indexOf(x.modulo) >= 0 || vePatrulha_(u, x, cli));
      return { agora: agora, versao: VERSAO_API, usuario: meuUser_(u), cfg: { rios: riosCliente_(todos, minhas) }, resultados: resultados,
        // nomes para escolher o responsável: os técnicos da própria empresa e os da Romseg (só nome e perfil)
        usuarios: rows_('Usuarios').filter(x => x.ativo === 'Sim' && (x.perfil === 'Técnico' || (x.perfil === 'Cliente' && empresasDe_(x).some(e => minhas.indexOf(e) >= 0)))).map(x => ({ id: x.id, nome: x.nome, perfil: x.perfil, ativo: x.ativo, empresas: x.perfil === 'Cliente' ? empresasDe_(x).filter(e => minhas.indexOf(e) >= 0) : [] })),
        registros: todos.filter(dele).map(regPub_),
        empresas: rows_('Empresas').filter(e => minhas.indexOf(e.id) >= 0).map(e => ({ id: e.id, razao: e.razao, fantasia: e.fantasia, cnpj: e.cnpj, cidade: e.cidade, uf: e.uf, ativo: e.ativo, atualizado: e.atualizado })) };
    }
    return {
      agora: agora,
      versao: VERSAO_API,
      usuario: meuUser_(u),
      cfg: cfg_(),
      resultados: resultados,
      empresas: rows_('Empresas').filter(novos).map(e => limpa_(e)),
      registros: todos.filter(novos).filter(x => podeVer_(u, x.modulo, x.json) && veRasc_(u, x)).map(regPub_),
      // o administrador recebe o cadastro completo; os demais, só nome e perfil (para o cronograma)
      usuarios: rows_('Usuarios').filter(novos).map(x => PERM[u.perfil].admin ? pubUser_(x) : { id: x.id, nome: x.nome, perfil: x.perfil, ativo: x.ativo, empresas: x.perfil === 'Cliente' ? empresasDe_(x) : [] })
    };
  });
  if (!ehCliente_(u) && !saida.limpar) saida.msg = PropertiesService.getScriptProperties().getProperty('MSG_' + u.id) || '';   // última novidade nas conversas da pessoa
  if (PERM[u.perfil].tar && !saida.limpar) { const pr = PropertiesService.getScriptProperties().getProperties(); saida.psi = {}; Object.keys(pr).forEach(k => { if (k.indexOf('PSI_') === 0) saida.psi[k.slice(4)] = Number(pr[k]) || 0; }); }   // quantas respostas cada questionário já tem
  if (PERM[u.perfil].admin && !saida.limpar) { const p = PropertiesService.getScriptProperties(); saida.backup = { em: p.getProperty('BACKUP_ULT') || '', erro: p.getProperty('BACKUP_ERRO') || '', fotos: p.getProperty('BACKUP_FOTOS_FALTA') || '', ativo: !!p.getProperty('BACKUP_ATIVO') }; }
  return saida;
}
