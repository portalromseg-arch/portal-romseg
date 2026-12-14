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

const VERSAO_API = 1;
const ADMIN_INICIAL = 'portalromseg@gmail.com';
const DIAS_SESSAO = 90;              // sessão longa: permite abrir o app offline

const ABAS = {
  Usuarios: ['id', 'nome', 'login', 'perfil', 'ativo', 'salt', 'hash', 'atualizado', 'atualizadoPor'],
  Sessoes: ['token', 'usuario', 'criado', 'expira'],
  Empresas: ['id', 'codigo', 'razao', 'fantasia', 'cnpj', 'cpf', 'cnae', 'atividade', 'grau', 'fone', 'celular', 'email',
    'cep', 'logradouro', 'numero', 'bairro', 'cidade', 'uf', 'matriz', 'situacao', 'ativo', 'atualizado', 'atualizadoPor'],
  Registros: ['id', 'empresa', 'modulo', 'data', 'json', 'criado', 'criadoPor', 'atualizado', 'atualizadoPor', 'excluido'],
  Log: ['quando', 'usuario', 'acao', 'detalhe']
};

const PERFIS = ['Administrador', 'Técnico', 'Secretária'];
/* O que cada perfil pode fazer. Vamos ajustando aos poucos.
   editar: true = qualquer registro | 'proprios' = só os que ele criou */
const PERM = {
  'Administrador': { lancar: true, editar: true, excluir: true, admin: true },
  'Técnico': { lancar: true, editar: 'proprios', excluir: false, admin: false },
  'Secretária': { lancar: true, editar: 'proprios', excluir: false, admin: false }
};
const MODULOS = ['rio', 'cipa', 'auditoria', 'validade', 'plano', 'treinamento'];

/* ===================== INSTALAÇÃO ===================== */
function instalar() {
  const p = PropertiesService.getScriptProperties();
  let id = p.getProperty('DB');
  if (!id) {
    const ss = SpreadsheetApp.create('Portal ROMSEG – Banco de dados');
    id = ss.getId(); p.setProperty('DB', id);
  }
  Object.keys(ABAS).forEach(aba_);
  const padrao = db_().getSheetByName('Página1') || db_().getSheetByName('Sheet1');
  if (padrao && db_().getSheets().length > 1) db_().deleteSheet(padrao);
  if (!rows_('Usuarios').length) {
    const senha = Utilities.getUuid().slice(0, 8);
    const salt = Utilities.getUuid();
    append_('Usuarios', { id: Utilities.getUuid(), nome: 'Administrador', login: ADMIN_INICIAL, perfil: 'Administrador', ativo: 'Sim',
      salt: salt, hash: hash_(senha, salt), atualizado: agora_(), atualizadoPor: 'instalação' });
    Logger.log('USUÁRIO: ' + ADMIN_INICIAL + '   SENHA PROVISÓRIA: ' + senha + '   (troque no primeiro acesso)');
  }
  Logger.log('Planilha do banco: ' + db_().getUrl());
}

/* Use se esquecer a senha do administrador: gera uma nova e mostra no registro de execução */
function redefinirSenhaAdmin() {
  const u = rows_('Usuarios').find(x => x.login === ADMIN_INICIAL);
  if (!u) throw Error('Administrador inicial não encontrado.');
  const senha = Utilities.getUuid().slice(0, 8);
  u.salt = Utilities.getUuid(); u.hash = hash_(senha, u.salt); u.ativo = 'Sim'; u.atualizado = agora_();
  write_('Usuarios', u._row, u);
  Logger.log('NOVA SENHA PROVISÓRIA: ' + senha);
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
  sair: sair,
  trocarSenha: trocarSenha,
  sincronizar: sincronizar,
  salvarUsuario: salvarUsuario,
  importarEmpresas: importarEmpresas
};

/* ===================== ACESSO ===================== */
function pubUser_(u) { return { id: u.id, nome: u.nome, login: u.login, perfil: u.perfil, ativo: u.ativo, perm: PERM[u.perfil] || {} }; }

function login(loginTxt, senha) {
  loginTxt = String(loginTxt || '').trim().toLowerCase();
  const u = rows_('Usuarios').find(x => x.login.toLowerCase() === loginTxt);
  if (!u || u.ativo !== 'Sim' || hash_(String(senha || ''), u.salt) !== u.hash) {
    Utilities.sleep(800);
    throw Error('Usuário ou senha incorretos.');
  }
  const token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  const exp = new Date(Date.now() + DIAS_SESSAO * 864e5).toISOString();
  lock_(() => {
    const agora = agora_();
    // limpa sessões vencidas
    const sh = aba_('Sessoes');
    rows_('Sessoes').filter(s => s.expira < agora).map(s => s._row).sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
    append_('Sessoes', { token: token, usuario: u.id, criado: agora, expira: exp });
  });
  log_(u, 'login', '');
  return { token: token, usuario: pubUser_(u), expira: exp };
}

function auth_(token, soAdmin) {
  if (!token) throw Error('SESSAO|Faça login novamente.');
  const s = rows_('Sessoes').find(x => x.token === token);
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
  if (hash_(String(atual || ''), u.salt) !== u.hash) throw Error('Senha atual incorreta.');
  if (String(nova || '').length < 6) throw Error('A nova senha precisa ter pelo menos 6 caracteres.');
  return lock_(() => {
    const x = rows_('Usuarios').find(y => y.id === u.id);
    x.salt = Utilities.getUuid(); x.hash = hash_(nova, x.salt); x.atualizado = agora_(); x.atualizadoPor = u.login;
    write_('Usuarios', x._row, x); return true;
  });
}

function salvarUsuario(token, d) {
  const adm = auth_(token, true);
  d = d || {};
  const nome = String(d.nome || '').trim(), lg = String(d.login || '').trim().toLowerCase();
  if (!nome || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lg)) throw Error('Informe nome e e-mail válidos.');
  if (PERFIS.indexOf(d.perfil) < 0) throw Error('Perfil inválido.');
  return lock_(() => {
    const todos = rows_('Usuarios');
    if (todos.some(x => x.login.toLowerCase() === lg && x.id !== d.id)) throw Error('Já existe usuário com este e-mail.');
    let u = d.id ? todos.find(x => x.id === d.id) : null;
    if (u && u.id === adm.id && (d.ativo !== 'Sim' || d.perfil !== 'Administrador')) throw Error('Você não pode desativar o seu próprio acesso.');
    const novo = !u;
    if (novo) u = { id: Utilities.getUuid() };
    u.nome = nome; u.login = lg; u.perfil = d.perfil; u.ativo = d.ativo === 'Não' ? 'Não' : 'Sim';
    if (d.senha) {
      if (String(d.senha).length < 6) throw Error('A senha precisa ter pelo menos 6 caracteres.');
      u.salt = Utilities.getUuid(); u.hash = hash_(d.senha, u.salt);
    } else if (novo) throw Error('Informe uma senha provisória para o novo usuário.');
    u.atualizado = agora_(); u.atualizadoPor = adm.login;
    if (novo) append_('Usuarios', u); else write_('Usuarios', u._row, u);
    log_(adm, novo ? 'novo usuário' : 'editou usuário', lg);
    return pubUser_(u);
  });
}

/* ===================== EMPRESAS ===================== */
const CAMPOS_EMPRESA = ['codigo', 'razao', 'fantasia', 'cnpj', 'cpf', 'cnae', 'atividade', 'grau', 'fone', 'celular', 'email',
  'cep', 'logradouro', 'numero', 'bairro', 'cidade', 'uf', 'matriz', 'situacao', 'ativo'];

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
  CAMPOS_EMPRESA.forEach(k => { if (o[k] != null) e[k] = String(o[k]).slice(0, 2000); });
  e.ativo = e.ativo || 'Sim'; e.atualizado = agora_(); e.atualizadoPor = u.login;
  if (novo) append_('Empresas', e); else write_('Empresas', e._row, e);
  return limpa_(e);
}

/* ===================== REGISTROS (todos os módulos) ===================== */
function regPub_(r) {
  let dados = {}; try { dados = JSON.parse(r.json || '{}'); } catch (e) { }
  return { id: r.id, empresa: r.empresa, modulo: r.modulo, data: r.data, dados: dados, criado: r.criado, criadoPor: r.criadoPor,
    atualizado: r.atualizado, atualizadoPor: r.atualizadoPor, excluido: r.excluido === 'Sim' };
}

function salvarRegistro_(u, o, todos) {
  const perm = PERM[u.perfil];
  if (!/^[\w-]{8,80}$/.test(String(o.id || ''))) throw Error('Identificador inválido.');
  if (MODULOS.indexOf(o.modulo) < 0) throw Error('Módulo inválido.');
  if (!o.empresa) throw Error('Registro sem empresa.');
  const json = JSON.stringify(o.dados || {});
  if (json.length > 45000) throw Error('Registro grande demais. Reduza os textos.');
  const ex = todos.find(x => x.id === o.id);
  if (ex) {
    if (!(perm.editar === true || (perm.editar === 'proprios' && ex.criadoPor === u.login))) throw Error('Sem permissão para alterar este registro.');
    // conflito: alguém salvou depois da versão que este aparelho editou
    if ((o.base || '') !== ex.atualizado) return { conflito: true, servidor: regPub_(ex) };
  } else if (!perm.lancar) throw Error('Sem permissão para lançar.');
  const r = ex || { id: o.id, criado: agora_(), criadoPor: u.login, excluido: '' };
  r.empresa = String(o.empresa); r.modulo = o.modulo; r.data = String(o.data || '').slice(0, 10); r.json = json;
  r.atualizado = agora_(); r.atualizadoPor = u.login;
  if (ex) write_('Registros', ex._row, r); else { append_('Registros', r); r._row = aba_('Registros').getLastRow(); todos.push(r); }
  return { obj: regPub_(r) };
}

function excluirRegistro_(u, id, todos) {
  if (!PERM[u.perfil].excluir) throw Error('Sem permissão para excluir.');
  const ex = todos.find(x => x.id === id);
  if (!ex) return { obj: null };
  ex.excluido = 'Sim'; ex.atualizado = agora_(); ex.atualizadoPor = u.login;
  write_('Registros', ex._row, ex);
  log_(u, 'excluiu registro', ex.modulo + ' ' + id);
  return { obj: regPub_(ex) };
}

/* ===================== SINCRONIZAÇÃO =====================
   O aparelho manda a fila de alterações feitas (online ou offline) e a
   data da última sincronização; recebe o resultado de cada alteração
   e tudo o que mudou no servidor desde então. */
function sincronizar(token, req) {
  const u = auth_(token);
  req = req || {};
  return lock_(() => {
    const ops = Array.isArray(req.ops) ? req.ops.slice(0, 200) : [];
    const todos = rows_('Registros');
    const resultados = ops.map(op => {
      try {
        let r;
        if (op.tipo === 'registro') r = salvarRegistro_(u, op.obj || {}, todos);
        else if (op.tipo === 'excluir') r = excluirRegistro_(u, op.id, todos);
        else if (op.tipo === 'empresa') r = { empresa: salvarEmpresa_(u, op.obj || {}) };
        else throw Error('Operação desconhecida.');
        return Object.assign({ opId: op.opId, ok: true }, r);
      } catch (e) {
        return { opId: op.opId, ok: false, erro: String(e.message || e) };
      }
    });
    const agora = agora_(), desde = String(req.desde || '');
    const novos = x => !desde || x.atualizado > desde;
    return {
      agora: agora,
      usuario: pubUser_(u),
      resultados: resultados,
      empresas: rows_('Empresas').filter(novos).map(e => limpa_(e)),
      registros: todos.filter(novos).map(regPub_),
      usuarios: PERM[u.perfil].admin ? rows_('Usuarios').filter(novos).map(pubUser_) : []
    };
  });
}
