/* PORTAL ROMSEG – Gestão Integrada de SST
   App que funciona offline: tudo é gravado primeiro no aparelho (IndexedDB)
   e enviado ao servidor (Apps Script → planilha no Drive) assim que há internet. */
(function () {
'use strict';
const VERSAO_APP = '0.3.1';

/* ===================== UTILIDADES ===================== */
const $ = s => document.querySelector(s), $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtD = d => d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10).split('-').reverse().join('/') : (d || '');
const hoje = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const uid = () => 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function toast(m, ms) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), ms || 3200); }
let busyN = 0;
function busy(on, txt) { busyN = Math.max(0, busyN + (on ? 1 : -1)); $('#busyT').textContent = txt || 'Carregando…'; $('#busy').classList.toggle('on', busyN > 0); }
function dialogo(html, init) {
  return new Promise(res => {
    const d = $('#dlg'); $('#dlgB').innerHTML = html; d.showModal();
    const fim = v => { d.close(); res(v); };
    d.oncancel = e => { e.preventDefault(); fim(false); };
    init(fim, d);
  });
}
function confirma(msg, ok) {
  return dialogo(`<p style="margin-top:0">${esc(msg)}</p><div class="dlgbar"><button id="dN">Cancelar</button><button class="pri" id="dS">${esc(ok || 'Confirmar')}</button></div>`,
    fim => { $('#dN').onclick = () => fim(false); $('#dS').onclick = () => fim(true); });
}

/* ===================== BANCO LOCAL (IndexedDB) ===================== */
const DB = {
  db: null,
  abrir() {
    return new Promise((ok, no) => {
      const r = indexedDB.open('portal-romseg', 2);
      r.onupgradeneeded = e => {
        const d = r.result;
        if (e.oldVersion < 1) {
          d.createObjectStore('kv', { keyPath: 'k' });
          d.createObjectStore('empresas', { keyPath: 'id' });
          d.createObjectStore('registros', { keyPath: 'id' });
          d.createObjectStore('usuarios', { keyPath: 'id' });
          d.createObjectStore('fila', { keyPath: 'opId', autoIncrement: true });
        }
        if (e.oldVersion < 2) d.createObjectStore('midias', { keyPath: 'chave' });   // fotos e assinaturas
      };
      r.onsuccess = () => { DB.db = r.result; ok(); };
      r.onerror = () => no(r.error);
    });
  },
  tx(store, modo, fn) {
    return new Promise((ok, no) => {
      const t = DB.db.transaction(store, modo), s = t.objectStore(store);
      let out; const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => ok(out); t.onerror = () => no(t.error); t.onabort = () => no(t.error);
    });
  },
  get: (s, k) => DB.tx(s, 'readonly', x => x.get(k)),
  all: (s) => DB.tx(s, 'readonly', x => x.getAll()),
  put: (s, o) => DB.tx(s, 'readwrite', x => x.put(o)),
  add: (s, o) => DB.tx(s, 'readwrite', x => x.add(o)),
  del: (s, k) => DB.tx(s, 'readwrite', x => x.delete(k)),
  limpar: (s) => DB.tx(s, 'readwrite', x => x.clear()),
  putMany: (s, lista) => DB.tx(s, 'readwrite', x => { lista.forEach(o => x.put(o)); })
};
const kv = { get: async k => ((await DB.get('kv', k)) || {}).v, set: (k, v) => DB.put('kv', { k, v }) };

/* ===================== ESTADO ===================== */
const S = {
  api: '', token: '', user: null, empresaId: '', cfg: {},
  empresas: [], registros: [], usuarios: [], fila: [],
  sync: { rodando: false, ultima: '', erro: '' }
};
let SUJO = false, VIEW = null;   // VIEW = função que redesenha a tela atual
const empresa = id => S.empresas.find(e => e.id === id);
const nomeEmp = e => e ? (e.fantasia || e.razao || 'Empresa') : 'Empresa';
const isAdm = () => S.user && S.user.perfil === 'Administrador';
const perm = () => (S.user && S.user.perm) || {};
const regsEmp = mod => S.registros.filter(r => r.empresa === S.empresaId && r.modulo === mod && !r.excluido);
const podeEditar = r => perm().editar === true || (perm().editar === 'proprios' && (!r.criadoPor || (r.criadoPorId ? r.criadoPorId === S.user.id : r.criadoPor === S.user.login)));

async function carregarMemoria() {
  S.empresas = (await DB.all('empresas')).filter(e => e.ativo !== 'Não')
    .sort((a, b) => nomeEmp(a).localeCompare(nomeEmp(b), 'pt-BR'));
  S.registros = await DB.all('registros');
  S.usuarios = await DB.all('usuarios');
  S.fila = await DB.all('fila');
}

/* ===================== SERVIDOR ===================== */
async function api(fn, ...args) {
  if (!S.api) throw Error('Servidor não configurado.');
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
  let r;
  try {
    r = await fetch(S.api, { method: 'POST', body: JSON.stringify({ fn, args }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctl.signal, redirect: 'follow' });
  } catch (e) {
    throw Error(e.name === 'AbortError' ? 'O servidor demorou demais para responder.' : 'Sem conexão com o servidor.');
  } finally { clearTimeout(t); }
  let j; try { j = await r.json(); } catch (e) { throw Error('Resposta inválida do servidor. Confira o endereço configurado.'); }
  if (!j.ok) throw Error(j.error || 'Erro no servidor.');
  return j.data;
}
async function call(txt, fn, ...args) {
  busy(true, txt);
  try { return await api(fn, ...args); }
  catch (e) { toast(e.message.replace(/^SESSAO\|/, ''), 5000); throw e; }
  finally { busy(false); }
}

/* ===================== SINCRONIZAÇÃO ===================== */
/* Coloca uma alteração na fila. Várias edições do mesmo registro feitas
   sem internet viram uma só, mantendo a versão de origem (base). */
async function enfileirar(op) {
  if (op.tipo === 'registro') {
    const ant = S.fila.find(f => f.tipo === 'registro' && f.obj.id === op.obj.id && !f.erro);
    if (ant) { op.obj.base = ant.obj.base; ant.obj = op.obj; ant.quando = new Date().toISOString(); await DB.put('fila', ant); S.fila = await DB.all('fila'); return; }
  }
  op.quando = new Date().toISOString();
  await DB.add('fila', op);
  S.fila = await DB.all('fila');
}

/* Grava um registro de qualquer módulo: primeiro no aparelho, depois envia. */
async function salvarRegistro(modulo, id, data, dados, emp, semEnviar) {
  const ex = id ? S.registros.find(r => r.id === id) : null;
  const rec = {
    id: id || uid(), empresa: ex ? ex.empresa : (emp || S.empresaId), modulo, data: data || hoje(), dados,
    criado: ex ? ex.criado : new Date().toISOString(), criadoPor: ex ? ex.criadoPor : S.user.login, criadoPorId: ex ? ex.criadoPorId : S.user.id,
    atualizado: ex ? ex.atualizado : '', atualizadoPor: S.user.login, excluido: false, _pendente: true
  };
  await DB.put('registros', rec);
  await enfileirar({ tipo: 'registro', obj: { id: rec.id, empresa: rec.empresa, modulo, data: rec.data, dados, base: ex && !ex._novo ? ex.atualizado : '' } });
  await carregarMemoria(); status();
  if (!semEnviar) sincronizar();
  return rec;
}
async function excluirRegistro(r) {
  r.excluido = true; r._pendente = true;
  await DB.put('registros', r);
  await enfileirar({ tipo: 'excluir', id: r.id });
  await carregarMemoria(); status(); sincronizar();
}

let syncTimer = null;
async function sincronizar(manual) {
  if (!S.token || !S.api) return;
  if (S.sync.rodando) { S.sync.denovo = true; return; }
  if (!navigator.onLine) { if (manual) toast('Sem internet. Os dados ficam guardados no aparelho e serão enviados quando conectar.', 5000); status(); return; }
  S.sync.rodando = true; S.sync.erro = ''; status();
  let mudou = false;
  try {
    for (let volta = 0; volta < 20; volta++) {
      const fila = (await DB.all('fila')).filter(f => !f.erro);
      // lote limitado por quantidade e por tamanho (fotos são grandes)
      const lote = []; let tam = 0;
      for (const f of fila) { const t = JSON.stringify(f).length; if (lote.length && (lote.length >= 100 || tam + t > 6000000)) break; lote.push(f); tam += t; }
      const desde = (await kv.get('desde')) || '';
      const res = await api('sincronizar', S.token, { desde, ops: lote.map(f => Object.assign({}, f)) });
      for (const r of res.resultados) {
        const f = lote.find(x => x.opId === r.opId);
        if (!f) continue;
        if (r.ok && r.conflito) {
          // alguém salvou esse registro no servidor enquanto este aparelho editava
          const meu = S.registros.find(x => x.id === f.obj.id);
          const confl = (await kv.get('conflitos')) || [];
          confl.push({ quando: new Date().toISOString(), modulo: f.obj.modulo, empresa: f.obj.empresa, meu: f.obj.dados, servidor: r.servidor, titulo: tituloReg(meu || r.servidor) });
          await kv.set('conflitos', confl.slice(-50));
          await DB.put('registros', r.servidor);
          await DB.del('fila', f.opId);
        } else if (r.ok) {
          if (r.obj) await DB.put('registros', r.obj);
          if (r.empresa) await DB.put('empresas', r.empresa);
          await DB.del('fila', f.opId);
        } else {
          f.erro = r.erro; await DB.put('fila', f);   // fica parado até o usuário ver
        }
        mudou = true;
      }
      // o que mudou no servidor
      const pend = new Set((await DB.all('fila')).filter(f => f.tipo !== 'midia').map(f => f.tipo === 'registro' ? f.obj.id : f.id));
      if (res.empresas.length) { await DB.putMany('empresas', res.empresas); mudou = true; }
      const regs = res.registros.filter(r => !pend.has(r.id));
      if (regs.length) { await DB.putMany('registros', regs); mudou = true; }
      if (res.usuarios.length) { await DB.putMany('usuarios', res.usuarios); mudou = true; }
      S.user = res.usuario; await kv.set('user', S.user);
      if (res.cfg) { S.cfg = res.cfg; await kv.set('cfg', S.cfg); }
      await kv.set('desde', res.agora);
      S.sync.ultima = new Date().toISOString(); await kv.set('ultimaSync', S.sync.ultima);
      if (fila.length <= lote.length) break;
    }
  } catch (e) {
    S.sync.erro = e.message;
    if (/^SESSAO\|/.test(e.message)) { S.sync.erro = e.message.split('|')[1]; sessaoExpirada(); }
  } finally {
    S.sync.rodando = false;
    await carregarMemoria();
    status();
    if (mudou && !SUJO && VIEW) VIEW();
    if (S.sync.denovo) { S.sync.denovo = false; setTimeout(sincronizar, 300); }
  }
}
function status() {
  const b = $('#bSync'); if (!b) return;
  const n = S.fila.length, erros = S.fila.filter(f => f.erro).length;
  b.className = 'sync ' + (S.sync.rodando ? 'run' : !navigator.onLine ? 'off' : n ? 'pend' : 'on');
  $('#syncTxt').textContent = S.sync.rodando ? 'Sincronizando…' : !navigator.onLine ? (n ? `Offline · ${n} a enviar` : 'Offline')
    : erros ? `${erros} com erro` : n ? `${n} a enviar` : 'Sincronizado';
}
async function sessaoExpirada() {
  S.token = ''; await kv.set('token', '');
  toast('Sua sessão expirou. Entre novamente; os dados não enviados continuam guardados.', 6000);
  telaLogin();
}

/* ===================== TELAS: CONFIGURAÇÃO E LOGIN ===================== */
function telaServidor() {
  VIEW = null;
  $('#view').innerHTML = `<div class="box"><h2>Configurar servidor</h2>
   <p class="hint">Cole o endereço do App da Web do Apps Script (termina em <b>/exec</b>). Isso é feito uma vez só em cada aparelho.</p>
   <div class="f"><label>Endereço do servidor</label><input id="sUrl" value="${esc(S.api)}" placeholder="https://script.google.com/macros/s/…/exec"></div>
   <button class="pri" id="sOk" style="width:100%">Testar e salvar</button></div>`;
  $('#sOk').onclick = async () => {
    const u = $('#sUrl').value.trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) return toast('Endereço inválido. Ele deve começar com https://script.google.com/macros/s/ e terminar em /exec');
    const ant = S.api; S.api = u;
    try { await call('Testando…', 'ping'); } catch (e) { S.api = ant; return; }
    await kv.set('api', u); toast('Servidor configurado ✔'); telaLogin();
  };
}

function telaLogin() {
  VIEW = null; $('#empTopo').textContent = 'Gestão Integrada de SST';
  $('#view').innerHTML = `<form class="box" id="fL"><h2>Entrar</h2>
   ${navigator.onLine ? '' : '<div class="aviso">Você está sem internet. O primeiro acesso em cada aparelho precisa de conexão.</div>'}
   <div class="f"><label>Usuário</label><input name="login" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${esc((S.user || {}).login || '')}" placeholder="Ex.: romel"></div>
   <div class="f"><label>Senha</label><input name="senha" type="password" autocomplete="current-password" required></div>
   <button class="pri" style="width:100%">Entrar</button>
   <p class="hint" style="margin-bottom:0">Esqueceu a senha? Peça ao administrador para definir uma nova.</p>
   <p style="text-align:center;margin:14px 0 0">Ainda não tem acesso? <a href="#" id="lCad"><b>Cadastre-se</b></a></p>
   ${S.api && !window.ROMSEG_API ? '<p class="hint"><a href="#" id="lSrv">Alterar servidor</a></p>' : ''}</form>`;
  if ($('#lSrv')) $('#lSrv').onclick = e => { e.preventDefault(); telaServidor(); };
  $('#lCad').onclick = e => { e.preventDefault(); telaCadastro(); };
  $('#fL').onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    let r; try { r = await call('Entrando…', 'login', d.login, d.senha); } catch (x) { return; }
    const outro = S.user && S.user.login !== r.usuario.login;
    if (outro && S.fila.length && !(await confirma(`Há ${S.fila.length} alteração(ões) de ${S.user.login} ainda não enviadas neste aparelho. Elas serão enviadas com o seu login. Continuar?`))) return;
    S.token = r.token; S.user = r.usuario;
    await kv.set('token', S.token); await kv.set('user', S.user);
    if (outro) { await kv.set('empresa', ''); S.empresaId = ''; }
    busy(true, 'Baixando dados…'); await sincronizar(); busy(false);
    if (S.sync.erro) toast(S.sync.erro, 5000);
    mural();
  };
}

function telaCadastro() {
  VIEW = null;
  $('#view').innerHTML = `<form class="box" id="fC"><h2>Pedir acesso</h2>
   <p class="hint">Preencha seus dados. O administrador vai aprovar e definir o seu perfil; depois disso você já consegue entrar.</p>
   ${navigator.onLine ? '' : '<div class="aviso">Você está sem internet. O cadastro precisa de conexão.</div>'}
   <div class="f"><label>Nome completo</label><input name="nome" required autocomplete="name"></div>
   <div class="f"><label>Usuário (para entrar no portal)</label><input name="login" required autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Ex.: maria.silva"></div>
   <div class="f"><label>E-mail (opcional)</label><input name="email" type="email" autocomplete="email"></div>
   <div class="f"><label>Senha (mínimo 6 caracteres)</label><input name="senha" type="password" required autocomplete="new-password"></div>
   <div class="f"><label>Repita a senha</label><input name="senha2" type="password" required autocomplete="new-password"></div>
   <button class="pri" style="width:100%">Enviar cadastro</button>
   <p style="text-align:center;margin:14px 0 0"><a href="#" id="lVolta">← Voltar para o login</a></p></form>`;
  $('#lVolta').onclick = e => { e.preventDefault(); telaLogin(); };
  $('#fC').onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    if (d.senha !== d.senha2) return toast('As senhas não conferem.');
    if (d.senha.length < 6) return toast('A senha precisa ter pelo menos 6 caracteres.');
    delete d.senha2;
    let r; try { r = await call('Enviando…', 'cadastrar', d); } catch (x) { return; }
    $('#view').innerHTML = `<div class="box"><h2>Cadastro enviado ✔</h2><p>Seu usuário é <b>${esc(r.login)}</b>.</p>
     <p>Assim que o administrador aprovar, você poderá entrar com ele e a senha que criou.</p><button class="pri" id="bOk" style="width:100%">Ir para o login</button></div>`;
    S.user = Object.assign({}, S.user || {}, { login: r.login });
    $('#bOk').onclick = telaLogin;
  };
}

async function sair() {
  const n = S.fila.length;
  if (n && !(await confirma(`Há ${n} alteração(ões) ainda não enviadas. Se sair, elas continuam guardadas e serão enviadas no próximo login neste aparelho. Sair mesmo assim?`, 'Sair'))) return;
  if (navigator.onLine) api('sair', S.token).catch(() => { });
  S.token = ''; await kv.set('token', ''); telaLogin();
}

/* ===================== ESCOLHA DA EMPRESA ===================== */
let BUSCA = '';
async function telaEmpresas() {
  VIEW = telaEmpresas; SUJO = false;
  $('#empTopo').textContent = 'Escolha a empresa';
  const rec = ((await kv.get('recentes')) || []).map(empresa).filter(Boolean);
  const q = norm(BUSCA).trim(), qd = q.replace(/\D/g, '');
  const achados = q ? S.empresas.filter(e => norm([e.fantasia, e.razao, e.cidade, e.codigo].join(' ')).includes(q) || (qd.length >= 3 && String(e.cnpj || e.cpf || '').replace(/\D/g, '').includes(qd))) : [];
  const item = e => `<button class="emp" data-id="${esc(e.id)}"><b>${esc(nomeEmp(e))}</b><small>${esc(e.razao && e.razao !== e.fantasia ? e.razao + ' · ' : '')}${esc(e.cnpj || e.cpf || '')}${e.cidade ? ' · ' + esc(e.cidade) + '/' + esc(e.uf) : ''}</small></button>`;
  $('#view').innerHTML = `
   <p class="hello">Olá, <b>${esc(S.user.nome)}</b>. Qual empresa você vai atender?</p>
   <div class="toolbar"><input id="q" placeholder="Buscar por nome, fantasia, CNPJ, cidade ou código…" value="${esc(BUSCA)}" autocomplete="off"></div>
   ${!S.empresas.length ? `<div class="empty">Nenhuma empresa no aparelho ainda.${isAdm() ? '<br><br><button class="pri" id="bImp">Importar planilha de empresas</button>' : '<br>Conecte-se à internet e aguarde a sincronização.'}</div>` :
     q ? (achados.length ? achados.slice(0, 60).map(item).join('') + (achados.length > 60 ? `<p class="hint">Mostrando 60 de ${achados.length}. Refine a busca.</p>` : '') : '<div class="empty">Nenhuma empresa encontrada.</div>')
       : (rec.length ? `<div class="grp">Usadas recentemente</div>${rec.map(item).join('')}` : '') + `<p class="hint">${S.empresas.length} empresas cadastradas. Digite para buscar.</p>`}
   <div class="toolbar" style="margin-top:20px"><button id="bVolta">← Mural</button><div class="sp"></div>${isAdm() ? `<button id="bUsr">👤 Usuários${pendUsr() ? ` <b style="color:var(--red)">(${pendUsr()} aguardando)</b>` : ''}</button>` : ''}<button id="bSair">Sair</button></div>`;
  const qi = $('#q');
  qi.oninput = () => { BUSCA = qi.value; const p = qi.selectionStart; telaEmpresas().then(() => { $('#q').focus(); $('#q').setSelectionRange(p, p); }); };
  $$('.emp').forEach(b => b.onclick = () => escolher(b.dataset.id));
  if ($('#bImp')) $('#bImp').onclick = telaImportar;
  $('#bVolta').onclick = mural;
  $('#bSair').onclick = sair;
  if ($('#bUsr')) $('#bUsr').onclick = abrirUsuarios;
}
async function escolher(id, semAbrir) {
  S.empresaId = id; BUSCA = '';
  await kv.set('empresa', id);
  const rec = ((await kv.get('recentes')) || []).filter(x => x !== id); rec.unshift(id);
  await kv.set('recentes', rec.slice(0, 8));
  if (!semAbrir) home();
}

/* ===================== INÍCIO ===================== */
const MODS = [
  { id: 'rio', ic: '⚠', nome: 'Investigação de acidentes (RIO)', desc: 'Acidentes, incidentes e desvios críticos', ok: true },
  { id: 'cipa', ic: '👥', nome: 'Processo da CIPA', desc: 'Eleição, gestão, reuniões e atas' },
  { id: 'auditoria', ic: '🔎', nome: 'Auditorias', desc: 'Requisitos, evidências e não conformidades' },
  { id: 'validade', ic: '📅', nome: 'Controle de validades', desc: 'PGR, PCMSO, laudos, AVCB, brigada', ok: true },
  { id: 'plano', ic: '📌', nome: 'Plano de ação integrado', desc: 'Todas as ações da empresa', ok: true },
  { id: 'treinamento', ic: '🎓', nome: 'Treinamentos', desc: 'Turmas, participantes e vencimentos' }
];
const atrasada = a => a.status !== 'Concluída' && a.prazo && a.prazo < hoje();

function home() {
  if (!S.empresaId || !empresa(S.empresaId)) return telaEmpresas();
  VIEW = home; SUJO = false;
  const e = empresa(S.empresaId);
  $('#empTopo').textContent = nomeEmp(e);
  const rios = regsEmp('rio'), riosAb = rios.filter(r => rioSt(r.dados) === 'ab').length;
  const acoes = acoesIntegradas().map(x => x.a), abertas = acoes.filter(a => a.status !== 'Concluída'), atr = abertas.filter(atrasada).length;
  const conflitos = S.fila.filter(f => f.erro).length;
  const val = validadesDe(S.empresaId), vv = val.filter(x => x.st === 'vencido'), va = val.filter(x => x.st === 'avencer');
  $('#view').innerHTML = `
   <div class="ttl"><button id="bMural">← Mural</button><h2>${esc(nomeEmp(e))}</h2><button id="bTroca">⇄ Trocar</button></div>
   <p class="hint" style="margin-top:-6px">${esc(e.razao || '')}${e.cnpj ? ' · CNPJ ' + esc(e.cnpj) : ''}${e.cnae ? ' · CNAE ' + esc(e.cnae) : ''}${e.grau ? ' · Grau de risco ' + esc(e.grau) : ''}</p>
   ${vv.length ? `<button class="al v" data-m="validade">⛔ <span><b>Documento(s) vencido(s):</b> ${vv.map(x => esc(x.doc.nome.split(' - ')[0]) + ' (' + fmtD(x.d.vencimento) + ')').join(' · ')}</span><u>Ver</u></button>` : ''}
   ${va.length ? `<button class="al a" data-m="validade">⏰ <span><b>A vencer em 30 dias:</b> ${va.map(x => esc(x.doc.nome.split(' - ')[0]) + ' (' + fmtD(x.d.vencimento) + ')').join(' · ')}</span><u>Ver</u></button>` : ''}
   ${conflitos ? `<div class="erro">⚠ ${conflitos} alteração(ões) não puderam ser enviadas. <a href="#" id="lPend">Ver detalhes</a></div>` : ''}
   <div class="cards">
    <div class="card ${abertas.length ? 'alert' : ''}"><b>${abertas.length}</b><span>Ações abertas</span></div>
    <div class="card ${atr ? 'alert' : ''}"><b>${atr}</b><span>Ações atrasadas</span></div>
    <div class="card ${riosAb ? 'alert' : ''}"><b>${riosAb}</b><span>RIOs em aberto</span></div>
    <div class="card ${vv.length ? 'alert' : ''}"><b>${vv.length + va.length}</b><span>Validades em alerta</span></div>
   </div>
   <div class="grp">Módulos</div>
   <div class="tiles">${MODS.map(m => `<button class="tile ${m.ok ? '' : 'off'}" data-m="${m.id}"><div class="ic">${m.ic}</div><div><b>${esc(m.nome)}</b><span>${m.ok ? esc(m.desc) : 'Em construção'}</span></div>${m.id === 'plano' && atr ? `<i class="badge">${atr}</i>` : ''}</button>`).join('')}</div>
   `;
  $('#bTroca').onclick = telaEmpresas; $('#bMural').onclick = mural;
  if ($('#lPend')) $('#lPend').onclick = ev => { ev.preventDefault(); telaSync(); };
  const M = { plano: plano, rio: rioLista, validade: validades };
  $$('[data-m]').forEach(b => b.onclick = () => M[b.dataset.m] ? M[b.dataset.m]() : toast('Este módulo ainda está em construção.'));
  window.scrollTo(0, 0);
}
function topo(t) { return `<div class="ttl"><button id="bVolta">← Voltar</button><h2>${esc(t)}</h2></div>`; }
async function sairTela(fn) { if (SUJO && !(await confirma('Há alterações não salvas. Sair mesmo assim?', 'Sair'))) return; SUJO = false; fn(); }
function ligaVolta(fn) { const b = $('#bVolta'); if (b) b.onclick = () => sairTela(fn || home); }
function tituloReg(r) { if (!r) return ''; const d = r.dados || {}; return r.modulo === 'agenda' ? 'Cronograma – ' + fmtD(d.data) + ' – ' + ondeVisita(d) : r.modulo === 'validade' ? 'Validade – ' + (d.doc || '') : r.modulo === 'rio' ? 'RIO ' + numStr(d) + ' – ' + (d.tipoOcorr || '') + (d.local ? ' – ' + d.local : '') : d.acao || d.titulo || d.descricao || r.modulo; }

/* ===================== PLANO DE AÇÃO INTEGRADO ===================== */
const ST_PLANO = ['Aberta', 'Em andamento', 'Concluída'];
let PF = 'abertas', PQ = '';
/* Plano integrado = ações lançadas direto + ações do plano de cada RIO (e, depois, dos outros módulos) */
const ST_DE_RIO = s => s === 'Pendente' || !s ? 'Aberta' : s, ST_PARA_RIO = s => s === 'Aberta' ? 'Pendente' : s;
function acoesIntegradas() {
  const out = regsEmp('plano').map(r => ({ r, a: r.dados, tipo: 'plano' }));
  regsEmp('rio').forEach(r => (r.dados.plano || []).forEach((p, i) => {
    if (!p.acao) return;
    out.push({ r, i, tipo: 'rio', a: { acao: p.acao, origem: 'RIO ' + numStr(r.dados), responsavel: p.resp, prazo: p.termino, status: ST_DE_RIO(p.status) } });
  }));
  return out;
}
function plano() {
  VIEW = plano; SUJO = false;
  const q = norm(PQ);
  const todas = acoesIntegradas();
  const lista = todas.filter(x => {
    const a = x.a;
    return (PF === 'todas' || (PF === 'atrasadas' ? atrasada(a) : PF === 'concluidas' ? a.status === 'Concluída' : a.status !== 'Concluída'))
      && (!q || norm([a.acao, a.origem, a.responsavel, a.obs].join(' ')).includes(q));
  }).sort((x, y) => (x.a.prazo || '9').localeCompare(y.a.prazo || '9'));
  const tag = a => a.status === 'Concluída' ? 's-ok' : atrasada(a) ? 's-nc' : a.status === 'Em andamento' ? 's-pe' : 's-ab';
  $('#view').innerHTML = topo('Plano de ação integrado') + `
   <div class="toolbar">
    <select id="fP">${[['abertas', 'Abertas'], ['atrasadas', 'Atrasadas'], ['concluidas', 'Concluídas'], ['todas', 'Todas']].map(([v, l]) => `<option value="${v}" ${PF === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input id="q" placeholder="Buscar ação, origem, responsável…" value="${esc(PQ)}">
    ${perm().lancar ? '<button class="pri" id="bNova">+ Nova ação</button>' : ''}
   </div>
   ${lista.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Ação</th><th class="hide-m">Origem</th><th class="hide-m">Responsável</th><th>Prazo</th><th>Situação</th></tr></thead><tbody>
    ${lista.map(x => { const a = x.a, r = x.r; return `<tr class="cl" data-id="${esc(r.id)}" data-i="${x.tipo === 'rio' ? x.i : ''}"><td>${esc(a.acao)}${r._pendente ? ' <span class="tag s-na" title="Ainda não enviada ao servidor">⏳</span>' : ''}</td><td class="hide-m">${esc(a.origem) || '—'}</td><td class="hide-m">${esc(a.responsavel) || '—'}</td>
     <td class="${atrasada(a) ? 'late' : ''}" style="white-space:nowrap">${fmtD(a.prazo) || '—'}</td><td><span class="tag ${tag(a)}">${atrasada(a) ? 'Atrasada' : esc(a.status)}</span></td></tr>`; }).join('')}
   </tbody></table></div>` : `<div class="empty">${todas.length ? 'Nenhuma ação neste filtro.' : 'Nenhuma ação cadastrada para esta empresa.'}</div>`}`;
  ligaVolta();
  $('#fP').onchange = e => { PF = e.target.value; plano(); };
  $('#q').oninput = e => { PQ = e.target.value; const p = e.target.selectionStart; plano(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  if ($('#bNova')) $('#bNova').onclick = () => planoForm();
  $$('tr[data-id]').forEach(tr => tr.onclick = () => {
    const r = S.registros.find(x => x.id === tr.dataset.id);
    r.modulo === 'rio' ? acaoRio(r, +tr.dataset.i) : planoForm(r);
  });
  window.scrollTo(0, 0);
}
/* Ação que veio de um RIO: muda a situação aqui mesmo ou abre o RIO */
function acaoRio(r, i) {
  const p = r.dados.plano[i], pode = podeEditar(r);
  dialogo(`<h3 style="margin-top:0">Ação do RIO ${numStr(r.dados)}</h3><p>${esc(p.acao)}</p>
   <p class="hint">Responsável: ${esc(p.resp) || '—'} · Término: ${fmtD(p.termino) || '—'}</p>
   <div class="f"><label>Situação</label><select id="aSt" ${pode ? '' : 'disabled'}>${ST_PLANO.map(s => `<option ${ST_DE_RIO(p.status) === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
   <div class="dlgbar"><button id="aF">Fechar</button><button id="aR">Abrir o RIO</button>${pode ? '<button class="pri" id="aS">Salvar</button>' : ''}</div>`, fim => {
    $('#aF').onclick = () => fim(); $('#aR').onclick = () => { fim(); rioForm(r.id); };
    if ($('#aS')) $('#aS').onclick = async () => {
      const d = JSON.parse(JSON.stringify(r.dados)); d.plano[i].status = ST_PARA_RIO($('#aSt').value);
      await salvarRegistro('rio', r.id, r.data, d); fim(); toast('Situação atualizada ✔'); plano();
    };
  });
}
function planoForm(r) {
  VIEW = null; SUJO = false;
  const a = r ? r.dados : { status: 'Aberta' };
  const pode = r ? podeEditar(r) : perm().lancar;
  $('#view').innerHTML = topo(r ? 'Ação do plano' : 'Nova ação') + `<form id="fA"><div class="sec"><h2>${esc(nomeEmp(empresa(S.empresaId)))}</h2><div class="in">
   <div class="f c12"><label>Ação *</label><textarea name="acao" required>${esc(a.acao)}</textarea></div>
   <div class="f c6"><label>Origem</label><input name="origem" value="${esc(a.origem)}" placeholder="Ex.: Inspeção, auditoria, RIO, CIPA…"></div>
   <div class="f c6"><label>Responsável</label><input name="responsavel" value="${esc(a.responsavel)}"></div>
   <div class="f c4"><label>Prazo</label><input type="date" name="prazo" value="${esc(a.prazo)}"></div>
   <div class="f c4"><label>Situação</label><select name="status">${ST_PLANO.map(s => `<option ${a.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
   <div class="f c4"><label>Concluída em</label><input type="date" name="conclusao" value="${esc(a.conclusao)}"></div>
   <div class="f c12"><label>Observações / evidência</label><textarea name="obs">${esc(a.obs)}</textarea></div>
   ${r ? `<div class="c12 hint">Criada por ${esc(r.criadoPor)}${r.atualizadoPor ? ' · última alteração: ' + esc(r.atualizadoPor) : ''}${r._pendente ? ' · <b>aguardando envio ao servidor</b>' : ''}</div>` : ''}
  </div></div>
  <div class="formbar">${r && perm().excluir ? '<button type="button" class="dan" id="bDel">Excluir</button>' : ''}<div style="flex:1"></div><button type="button" id="bV">Voltar</button>${pode ? '<button class="pri">Salvar</button>' : ''}</div></form>`;
  if (!pode) $$('#fA input,#fA textarea,#fA select').forEach(x => x.disabled = true);
  const f = $('#fA');
  f.oninput = () => { SUJO = true; };
  f.status.onchange = () => { if (f.status.value === 'Concluída' && !f.conclusao.value) f.conclusao.value = hoje(); SUJO = true; };
  ligaVolta(plano); $('#bV').onclick = () => sairTela(plano);
  f.onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (!d.acao.trim()) return toast('Descreva a ação.');
    await salvarRegistro('plano', r && r.id, hoje(), d);
    SUJO = false; toast(navigator.onLine ? 'Ação salva ✔' : 'Ação salva no aparelho ✔ Será enviada quando houver internet.', 4000); plano();
  };
  if ($('#bDel')) $('#bDel').onclick = async () => { if (!(await confirma('Excluir esta ação?', 'Excluir'))) return; await excluirRegistro(r); SUJO = false; toast('Ação excluída'); plano(); };
  window.scrollTo(0, 0);
}

/* ===================== FOTOS E ASSINATURAS (guardadas no aparelho) ===================== */
/* Cada imagem recebe uma chave. Fica no aparelho (store "midias") e entra na fila
   para ir à pasta do Drive. Em outro aparelho, é baixada quando há internet. */
async function guardarMidia(b64, mime, registro) {
  const chave = 'm' + uid();
  await DB.put('midias', { chave, b64, mime });
  await enfileirar({ tipo: 'midia', chave, b64, mime, registro });
  return chave;
}
async function obterMidias(chaves) {
  const out = {}, faltam = [];
  for (const k of chaves.filter(Boolean)) { const m = await DB.get('midias', k); if (m) out[k] = 'data:' + m.mime + ';base64,' + m.b64; else faltam.push(k); }
  if (faltam.length && navigator.onLine && S.token) {
    try {
      for (let i = 0; i < faltam.length; i += 10) {
        const r = await api('midias', S.token, faltam.slice(i, i + 10));
        for (const k of Object.keys(r)) { await DB.put('midias', { chave: k, b64: r[k].b64, mime: r[k].mime }); out[k] = 'data:' + r[k].mime + ';base64,' + r[k].b64; }
      }
    } catch (e) { }
  }
  return out;
}
async function prepararFoto(arq) {
  if (arq.size > 25000000) throw Error('Selecione uma imagem de até 25 MB.');
  const url = URL.createObjectURL(arq);
  try {
    const im = new Image();
    await new Promise((ok, no) => { im.onload = ok; im.onerror = () => no(Error('Formato de foto não suportado. Use JPG ou PNG.')); im.src = url; });
    const c = document.createElement('canvas'), ctx = c.getContext('2d');
    for (const max of [1280, 1000, 760]) {
      const k = Math.min(1, max / Math.max(im.width, im.height));
      c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(im, 0, 0, c.width, c.height);
      for (const q of [.8, .65, .5]) { const v = c.toDataURL('image/jpeg', q).split(',')[1]; if (v.length <= 480000) return v; }
    }
    throw Error('Não foi possível reduzir a foto.');
  } finally { URL.revokeObjectURL(url); }
}
async function esperarSync(ms) { const t = Date.now(); while ((S.sync.rodando || S.sync.denovo) && Date.now() - t < (ms || 25000)) await new Promise(r => setTimeout(r, 300)); }

/* ===================== RIO – INVESTIGAÇÃO DE OCORRÊNCIAS ===================== */
const DIAS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const diaSem = d => d ? DIAS[new Date(d + 'T12:00').getDay()] : '';
const TIPO_OC = ['Acidente', 'Incidente', 'Desvio crítico'];
const TIPO_AC = ['Pessoal', 'Material/Bens/Equipamento', 'Ambiental', 'Acidente de trajeto', 'Não se aplica'];
const CLASSIF = ['Sem afastamento', 'Com afastamento', 'Fatal', 'Não se aplica'];
const ST_RIO = ['Pendente', 'Em andamento', 'Concluída'];
const COMK = ['tec', 'cipa', 'lider', 'colab'], COML = { tec: 'Técnico de segurança', cipa: 'CIPA', lider: 'Líder', colab: 'Colaborador' };
const numStr = d => d && d.num ? String(d.num).padStart(3, '0') + '/' + d.ano : 'Provisório';
const rioPlano = d => (d.plano || []).filter(a => a.acao);
const rioSt = d => { const p = rioPlano(d); return p.length && p.every(a => a.status === 'Concluída') ? 'ok' : 'ab'; };
let RF = { q: '', tipo: '', st: '' }, CUR = null;

function rioLista() {
  VIEW = rioLista; SUJO = false; CUR = null;
  const rios = regsEmp('rio');
  const cnt = t => rios.filter(r => r.dados.tipoOcorr === t).length;
  const acts = rios.flatMap(r => rioPlano(r.dados).filter(a => a.status !== 'Concluída')), late = acts.filter(a => a.termino && a.termino < hoje()).length;
  const q = norm(RF.q);
  const list = rios.filter(r => { const d = r.dados; return (!RF.tipo || d.tipoOcorr === RF.tipo) && (!RF.st || rioSt(d) === RF.st) && (!q || norm([numStr(d), d.nome, d.local, d.descricao, d.area, d.cargo].join(' ')).includes(q)); })
    .sort((a, b) => (b.dados.data || '').localeCompare(a.dados.data || '') || ((b.dados.num || 9999) - (a.dados.num || 9999)));
  $('#view').innerHTML = topo('RIO – Investigação de Ocorrências') + `
   <div class="cards">
    <div class="card"><b>${rios.length}</b><span>RIOs</span></div><div class="card"><b>${cnt('Acidente')}</b><span>Acidentes</span></div>
    <div class="card"><b>${cnt('Incidente')}</b><span>Incidentes</span></div><div class="card"><b>${cnt('Desvio crítico')}</b><span>Desvios críticos</span></div>
    <div class="card"><b>${acts.length}</b><span>Ações pendentes</span></div><div class="card ${late ? 'alert' : ''}"><b>${late}</b><span>Ações atrasadas</span></div>
   </div>
   <div class="toolbar">
    <input id="q" placeholder="Buscar por nº, envolvido, local, descrição…" value="${esc(RF.q)}">
    <select id="ft"><option value="">Todos os tipos</option>${TIPO_OC.map(t => `<option ${RF.tipo === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <select id="fs"><option value="">Todos os status</option><option value="ab" ${RF.st === 'ab' ? 'selected' : ''}>Em aberto</option><option value="ok" ${RF.st === 'ok' ? 'selected' : ''}>Concluído</option></select>
    ${perm().lancar ? '<button class="pri" id="bNew">+ Novo RIO</button>' : ''}
   </div>
   ${list.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Nº</th><th>Data</th><th>Tipo</th><th class="hide-m">Envolvido</th><th class="hide-m">Local</th><th>Status</th><th>PDF</th></tr></thead><tbody>
    ${list.map(r => { const d = r.dados, p = rioPlano(d).filter(a => a.status !== 'Concluída'), l = p.filter(a => a.termino && a.termino < hoje()).length;
      return `<tr class="cl" data-id="${esc(r.id)}"><td><b>${numStr(d)}</b>${r._pendente ? ' <span class="tag s-na" title="Ainda não enviado ao servidor">⏳</span>' : ''}</td><td style="white-space:nowrap">${fmtD(d.data)}</td>
      <td><span class="tag t-${esc((d.tipoOcorr || '').split(' ')[0])}">${esc(d.tipoOcorr)}</span></td><td class="hide-m">${esc(d.nome) || '—'}</td><td class="hide-m">${esc(d.local) || '—'}</td>
      <td><span class="tag ${rioSt(d) === 'ok' ? 's-ok' : 's-ab'}">${rioSt(d) === 'ok' ? 'Concluído' : 'Em aberto'}</span>${l ? `<br><span class="late">${l} ação(ões) atrasada(s)</span>` : ''}</td>
      <td><button class="sm" data-pdf="${esc(r.id)}" title="Baixar PDF">📄</button></td></tr>`; }).join('')}
   </tbody></table></div>` : `<div class="empty">${rios.length ? 'Nenhum RIO com esses filtros.' : 'Nenhum RIO registrado para esta empresa.'}</div>`}`;
  ligaVolta();
  $('#q').oninput = e => { RF.q = e.target.value; const p = e.target.selectionStart; rioLista(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  $('#ft').onchange = e => { RF.tipo = e.target.value; rioLista(); }; $('#fs').onchange = e => { RF.st = e.target.value; rioLista(); };
  if ($('#bNew')) $('#bNew').onclick = () => rioForm();
  $$('tr[data-id]').forEach(tr => tr.onclick = () => rioForm(tr.dataset.id));
  $$('[data-pdf]').forEach(b => b.onclick = async e => { e.stopPropagation(); const r = await carregaRio(b.dataset.pdf); baixarPdf(r); });
  window.scrollTo(0, 0);
}

function rioBlank() {
  const e = empresa(S.empresaId);
  return { id: '', num: null, ano: null, abertura: hoje(), empresa: nomeEmp(e), subcontratada: '', parceiro: false, tipoOcorr: '', tipoAcid: [], classif: '',
    nome: '', matricula: '', sexo: '', idade: '', estadoCivil: '', cargo: '', area: '', admissao: '', tempoCargo: '', lider: '', fonte: '',
    data: hoje(), hora: '', diaSemana: diaSem(hoje()), local: '', descricao: '', disposicao: [{ item: '', resp: '', prazo: '' }], fotos: [], marcas: [],
    partes: '', hospitalizado: '', tipoLesao: '', causasI: ['', ''], causasB: ['', ''], custo: '', alertaSMS: '', abrangencia: '', ferramenta: '',
    plano: [{ acao: '', inicio: '', termino: '', resp: '', status: 'Pendente' }],
    com: { tec: { nome: S.user.nome, data: '', ass: null }, cipa: { nome: '', data: '', ass: null }, lider: { nome: '', data: '', ass: null }, colab: { nome: '', data: '', ass: null } } };
}
/* Monta o RIO para a tela/relatório, com as imagens carregadas */
async function carregaRio(id) {
  const r = S.registros.find(x => x.id === id);
  const d = Object.assign(rioBlank(), JSON.parse(JSON.stringify(r.dados)));
  d.id = r.id; d._reg = { criadoPor: r.criadoPor, atualizadoPor: r.atualizadoPor, atualizado: r.atualizado, pendente: r._pendente, criadoPorId: r.criadoPorId };
  COMK.forEach(k => { d.com[k] = Object.assign({ nome: '', data: '', ass: '' }, d.com[k] || {}); });
  const chaves = (d.fotos || []).concat(COMK.map(k => d.com[k].ass)).filter(Boolean);
  busy(true, 'Abrindo RIO…'); let m; try { m = await obterMidias(chaves); } finally { busy(false); }
  d.fotos = (d.fotos || []).map(k => ({ chave: k, src: m[k] || null }));
  COMK.forEach(k => { const a = d.com[k].ass; d.com[k].ass = a ? { chave: a, src: m[a] || null } : null; });
  return d;
}
async function rioForm(id) {
  VIEW = null;
  CUR = id ? await carregaRio(id) : rioBlank();
  SUJO = false; renderRio();
}
const radio = (name, opts, val) => `<div class="opts">${opts.map(o => `<label><input type="radio" name="${name}" value="${esc(o)}" ${val === o ? 'checked' : ''}>${esc(o)}</label>`).join('')}</div>`;
const checks = (name, opts, vals) => `<div class="opts">${opts.map(o => `<label><input type="checkbox" name="${name}" value="${esc(o)}" ${(vals || []).includes(o) ? 'checked' : ''}>${esc(o)}</label>`).join('')}</div>`;
const fld = (k, label, cls = 'c4', type = 'text') => `<div class="f ${cls}"><label>${label}</label><input type="${type}" data-k="${k}" value="${esc(CUR[k])}"></div>`;

function renderRio() {
  const r = CUR, reg = r._reg || {};
  const pode = !r.id || podeEditar({ criadoPor: reg.criadoPor, criadoPorId: reg.criadoPorId });
  $('#view').innerHTML = `
  <div class="ttl"><button id="fBack0">← Voltar</button><h2>RIO nº ${numStr(r)}${r.num ? '' : ' <span class="hint">(o número é gerado ao sincronizar)</span>'}</h2>
   ${reg.criadoPor ? `<div class="hint">Criado por ${esc(reg.criadoPor)}${reg.atualizadoPor ? ` · última alteração: ${esc(reg.atualizadoPor)}` : ''}${reg.pendente ? ' · <b>aguardando envio</b>' : ''}</div>` : ''}</div>
  <div class="sec"><h2>Identificação</h2><div class="in">
   ${fld('abertura', 'Data de abertura', 'c4', 'date')}${fld('empresa', 'Empresa', 'c8')}
   ${fld('subcontratada', 'Subcontratada – nome', 'c8')}
   <div class="f c4"><label>&nbsp;</label><div class="opts"><label><input type="checkbox" id="parceiro" ${r.parceiro ? 'checked' : ''}>Parceiro</label></div></div>
   <div class="f c12"><label>Tipo da ocorrência *</label>${radio('tipoOcorr', TIPO_OC, r.tipoOcorr)}</div>
   <div class="f c12"><label>Tipo de acidente</label>${checks('tipoAcid', TIPO_AC, r.tipoAcid)}</div>
   <div class="f c12"><label>Classificação de acidente pessoal</label>${radio('classif', CLASSIF, r.classif)}</div>
  </div></div>
  <div class="sec"><h2>Integrante envolvido</h2><div class="in">
   ${fld('nome', 'Nome do integrante envolvido', 'c8')}${fld('matricula', 'Matrícula', 'c4')}
   <div class="f c4"><label>Sexo</label>${radio('sexo', ['Masc.', 'Fem.'], r.sexo)}</div>
   ${fld('idade', 'Idade', 'c4', 'number')}${fld('estadoCivil', 'Estado civil', 'c4')}
   ${fld('cargo', 'Cargo/Função', 'c6')}${fld('area', 'Área/Setor', 'c6')}
   ${fld('admissao', 'Data de admissão', 'c6')}${fld('tempoCargo', 'Tempo de cargo/função', 'c6')}
   ${fld('lider', 'Nome do líder / supervisor', 'c6')}${fld('fonte', 'Fonte / natureza da lesão', 'c6')}
  </div></div>
  <div class="sec"><h2>Descrição / caracterização da ocorrência</h2><div class="in">
   ${fld('data', 'Data da ocorrência *', 'c4', 'date')}${fld('hora', 'Hora', 'c4', 'time')}
   <div class="f c4"><label>Dia da semana</label><select id="dia"><option value="">Selecione…</option>${DIAS.map(d => `<option ${(r.diaSemana || diaSem(r.data)) === d ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
   ${fld('local', 'Local', 'c12')}
   <div class="f c12"><label>Descrição da ocorrência *</label><textarea data-k="descricao" rows="4">${esc(r.descricao)}</textarea></div>
  </div></div>
  <div class="sec"><h2>Ação de disposição</h2><div class="in"><div class="c12 rows" id="rDisp"></div></div></div>
  <div class="sec"><h2>Registros fotográficos</h2><div class="in"><div class="c12">
   <div class="photos" id="photos"></div>
   <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
    <label class="btn pri-o">📷 Tirar foto<input type="file" id="fCam" accept="image/*" capture="environment" hidden></label>
    <label class="btn">🖼 Galeria<input type="file" id="fPh" accept="image/*" multiple hidden></label>
    <span class="hint">Até 8 fotos. Funcionam sem internet e vão para o Drive ao sincronizar.</span></div>
  </div></div></div>
  <div class="sec"><h2>Saúde</h2><div class="in">
   <div class="f c4"><label>Localização da lesão – parte(s) do corpo</label>
    <div class="body-wrap" id="bodyW"><img src="img/corpo.png" alt="Corpo humano"></div>
    <div class="hint">Toque no desenho para marcar; toque na marca para remover.</div></div>
   <div class="c8" style="display:flex;flex-direction:column;gap:12px">
    <div class="f"><label>Parte(s) do corpo atingida(s) – descrição</label><input data-k="partes" value="${esc(r.partes)}" placeholder="Ex.: mão direita, dedo indicador"></div>
    <div class="f"><label>Hospitalizado?</label>${radio('hospitalizado', ['Sim', 'Não', 'Não se aplica'], r.hospitalizado)}</div>
    <div class="f"><label>Tipo de lesão</label><input data-k="tipoLesao" value="${esc(r.tipoLesao)}"></div>
   </div>
  </div></div>
  <div class="sec"><h2>Análise das causas imediatas e básicas</h2><div class="in">
   <div class="c6 rows"><div class="lbl">Causas imediatas</div><div class="hint">Qual situação ou condição estava imediatamente envolvida ou poderia ter causado o evento?</div><div id="rCI"></div></div>
   <div class="c6 rows"><div class="lbl">Causas básicas</div><div class="hint">Identificar as falhas de controle.</div><div id="rCB"></div></div>
   ${fld('custo', 'Valoração do custo do acidente', 'c12')}
   <div class="f c4"><label>Alerta de SST?</label>${radio('alertaSMS', ['Sim', 'Não'], r.alertaSMS)}</div>
   <div class="f c4"><label>Necessária análise de abrangência?</label>${radio('abrangencia', ['Sim', 'Não'], r.abrangencia)}</div>
   <div class="f c4"><label>Ferramenta específica de investigação?</label>${radio('ferramenta', ['Sim', 'Não'], r.ferramenta)}</div>
  </div></div>
  <div class="sec"><h2>Plano de ação</h2><div class="in"><div class="c12 hint">Ações corretivas / preventivas para eliminar as causas básicas. Elas aparecem também no Plano de ação integrado da empresa.</div><div class="c12 rows" id="rPlano"></div></div></div>
  <div class="sec"><h2>Comissão da investigação</h2><div class="in" id="com"></div></div>
  <div class="formbar">${r.id && perm().excluir ? '<button class="dan" id="fDel">Excluir</button>' : ''}<div style="flex:1"></div><button id="fBack">Voltar</button>${r.id ? '<button id="fPrint">🖨 Imprimir</button><button id="fPdf">📄 PDF</button>' : ''}${pode ? '<button class="pri" id="fSave">Salvar</button>' : ''}</div>`;

  $$('[data-k]').forEach(el => el.oninput = () => { CUR[el.dataset.k] = el.value; SUJO = true; if (el.dataset.k === 'data') { CUR.diaSemana = diaSem(el.value); $('#dia').value = CUR.diaSemana; } });
  $$('#view input[type=radio]').forEach(el => el.onchange = () => { CUR[el.name] = el.value; SUJO = true; });
  $$('input[name=tipoAcid]').forEach(el => el.onchange = () => { CUR.tipoAcid = $$('input[name=tipoAcid]:checked').map(i => i.value); SUJO = true; });
  $('#parceiro').onchange = e => { CUR.parceiro = e.target.checked; SUJO = true; };
  $('#dia').onchange = e => { CUR.diaSemana = e.target.value; SUJO = true; };
  rowsTable('rDisp', 'disposicao', [['item', 'Item', 'text'], ['resp', 'Responsável', 'text'], ['prazo', 'Prazo', 'text']], { item: '', resp: '', prazo: '' });
  listRows('rCI', 'causasI'); listRows('rCB', 'causasB');
  rowsTable('rPlano', 'plano', [['acao', 'Ação', 'text'], ['inicio', 'Início', 'date'], ['termino', 'Término', 'date'], ['resp', 'Responsável', 'text'], ['status', 'Status', 'sel']], { acao: '', inicio: '', termino: '', resp: '', status: 'Pendente' });
  renderPhotos(); bodyMarks(); renderCom();
  if (!pode) $$('#view input,#view textarea,#view select').forEach(x => x.disabled = true);
  const volta = () => sairTela(rioLista);
  $('#fBack').onclick = volta; $('#fBack0').onclick = volta;
  if ($('#fSave')) $('#fSave').onclick = () => salvaRio();
  if ($('#fPrint')) $('#fPrint').onclick = async () => { if (SUJO && pode && !(await salvaRio(true))) return; imprimir(montaRelatorio(CUR)); };
  if ($('#fPdf')) $('#fPdf').onclick = async () => { if (SUJO && pode && !(await salvaRio(true))) return; baixarPdf(CUR); };
  if ($('#fDel')) $('#fDel').onclick = async () => {
    if (!(await confirma('Excluir o RIO ' + numStr(CUR) + '? As ações dele saem do plano integrado.', 'Excluir'))) return;
    await excluirRegistro(S.registros.find(x => x.id === CUR.id)); SUJO = false; toast('RIO excluído'); rioLista();
  };
  window.scrollTo(0, 0);
}
function rowsTable(cid, key, cols, empty) {
  const box = $('#' + cid); CUR[key] = CUR[key] && CUR[key].length ? CUR[key] : [Object.assign({}, empty)];
  const draw = () => {
    box.innerHTML = `<div style="overflow:auto"><table><thead><tr>${cols.map(c => `<th>${c[1]}</th>`).join('')}<th></th></tr></thead><tbody>
     ${CUR[key].map((row, i) => `<tr>${cols.map(c => `<td>${c[2] === 'sel' ? `<select data-i="${i}" data-c="${c[0]}">${ST_RIO.map(o => `<option ${row[c[0]] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`
       : c[0] === 'acao' || c[0] === 'item' ? `<textarea rows="2" style="min-height:40px;min-width:170px" data-i="${i}" data-c="${c[0]}">${esc(row[c[0]])}</textarea>`
       : `<input type="${c[2]}" data-i="${i}" data-c="${c[0]}" value="${esc(row[c[0]])}">`}</td>`).join('')}
      <td><button class="sm dan" data-del="${i}" title="Remover">✕</button></td></tr>`).join('')}</tbody></table></div>
     <button class="sm add">+ Adicionar linha</button>`;
    box.querySelectorAll('[data-c]').forEach(el => el.oninput = el.onchange = () => { CUR[key][+el.dataset.i][el.dataset.c] = el.value; SUJO = true; });
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { CUR[key].splice(+b.dataset.del, 1); SUJO = true; draw(); });
    box.querySelector('.add').onclick = () => { CUR[key].push(Object.assign({}, empty)); draw(); };
  }; draw();
}
function listRows(cid, key) {
  const box = $('#' + cid); CUR[key] = CUR[key] || [];
  const draw = () => {
    box.innerHTML = CUR[key].map((v, i) => `<div style="display:flex;gap:6px;margin-top:6px"><input data-i="${i}" value="${esc(v)}"><button class="sm dan" data-del="${i}">✕</button></div>`).join('') + `<button class="sm add">+ Adicionar causa</button>`;
    box.querySelectorAll('input').forEach(el => el.oninput = () => { CUR[key][+el.dataset.i] = el.value; SUJO = true; });
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { CUR[key].splice(+b.dataset.del, 1); SUJO = true; draw(); });
    box.querySelector('.add').onclick = () => { CUR[key].push(''); draw(); };
  }; draw();
}
function renderPhotos() {
  const box = $('#photos');
  box.innerHTML = CUR.fotos.map((f, i) => `<div class="ph">${f.src ? `<img src="${f.src}" alt="Foto ${i + 1}">` : '<span class="hint" style="padding:8px;display:block">Foto disponível quando houver internet</span>'}<button data-i="${i}" title="Remover">✕</button></div>`).join('') || '<span class="hint">Nenhuma foto adicionada.</span>';
  box.querySelectorAll('button').forEach(b => b.onclick = () => { CUR.fotos.splice(+b.dataset.i, 1); SUJO = true; renderPhotos(); });
  const anexa = async e => {
    const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
    if (CUR.fotos.length + fs.length > 8) return toast('Limite de 8 fotos por RIO.');
    busy(true, 'Preparando foto…');
    try { for (const f of fs) CUR.fotos.push({ chave: '', src: 'data:image/jpeg;base64,' + await prepararFoto(f) }); SUJO = true; }
    catch (x) { toast(x.message); } finally { busy(false); }
    renderPhotos();
  };
  $('#fPh').onchange = anexa; $('#fCam').onchange = anexa;
}
function bodyMarks() {
  const w = $('#bodyW');
  const draw = () => { w.querySelectorAll('.mk').forEach(m => m.remove()); CUR.marcas.forEach(m => { const s = document.createElement('span'); s.className = 'mk'; s.style.left = m.x + '%'; s.style.top = m.y + '%'; w.appendChild(s); }); };
  w.onclick = e => {
    if (e.target.classList.contains('mk')) CUR.marcas.splice([...w.querySelectorAll('.mk')].indexOf(e.target), 1);
    else { const b = w.getBoundingClientRect(); CUR.marcas.push({ x: +((e.clientX - b.left) / b.width * 100).toFixed(1), y: +((e.clientY - b.top) / b.height * 100).toFixed(1) }); }
    SUJO = true; draw();
  };
  draw();
}
function renderCom() {
  $('#com').innerHTML = COMK.map(k => `<div class="c6 sigbox"><div class="lbl" style="color:var(--gd)">${COML[k]}</div>
   <div style="display:flex;gap:8px"><div class="f" style="flex:2"><label>Nome</label><input data-cm="${k}" data-f="nome" value="${esc(CUR.com[k].nome)}"></div>
   <div class="f" style="flex:1"><label>Data</label><input type="date" data-cm="${k}" data-f="data" value="${esc(CUR.com[k].data)}"></div></div>
   <label class="lbl">Assinatura</label><canvas class="sig" data-sig="${k}"></canvas>
   <div><button class="sm" data-clr="${k}">Limpar assinatura</button></div></div>`).join('');
  $$('[data-cm]').forEach(el => el.oninput = () => { CUR.com[el.dataset.cm][el.dataset.f] = el.value; SUJO = true; });
  $$('canvas.sig').forEach(setupSig);
  $$('[data-clr]').forEach(b => b.onclick = () => { CUR.com[b.dataset.clr].ass = null; SUJO = true; setupSig($(`[data-sig="${b.dataset.clr}"]`)); });
}
function setupSig(cv) {
  const k = cv.dataset.sig, r = cv.getBoundingClientRect(); cv.width = r.width * 2; cv.height = r.height * 2;
  const ctx = cv.getContext('2d'); ctx.scale(2, 2); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.strokeStyle = '#0b2a4a';
  const a = CUR.com[k].ass; if (a && a.src) { const im = new Image(); im.onload = () => ctx.drawImage(im, 0, 0, r.width, r.height); im.src = a.src; }
  let d = false; const p = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  cv.onpointerdown = e => { if (cv.closest('#view') && $('#fSave') === null) return; d = true; cv.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...p(e)); };
  cv.onpointermove = e => { if (!d) return; ctx.lineTo(...p(e)); ctx.stroke(); };
  cv.onpointerup = cv.onpointercancel = () => { if (!d) return; d = false; CUR.com[k].ass = { chave: '', src: cv.toDataURL('image/png') }; SUJO = true; };
}
/* Salva no aparelho e envia. silent = salvar antes de imprimir/PDF */
async function salvaRio(silent) {
  const r = CUR;
  if (!r.tipoOcorr) return toast('Selecione o tipo da ocorrência.'), false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.data || '')) return toast('Informe a data da ocorrência.'), false;
  if (!String(r.descricao || '').trim()) return toast('Descreva a ocorrência.'), false;
  const novo = !r.id; r.id = r.id || uid();
  busy(true, 'Salvando…');
  try {
    for (const f of r.fotos) if (!f.chave && f.src) f.chave = await guardarMidia(f.src.split(',')[1], 'image/jpeg', r.id);
    for (const k of COMK) { const a = r.com[k].ass; if (a && !a.chave && a.src) a.chave = await guardarMidia(a.src.split(',')[1], 'image/png', r.id); }
    const dados = {};
    Object.keys(r).forEach(k => { if (!['id', 'fotos', 'com', '_reg'].includes(k)) dados[k] = r[k]; });
    dados.fotos = r.fotos.map(f => f.chave).filter(Boolean);
    dados.com = {}; COMK.forEach(k => { const c = r.com[k]; dados.com[k] = { nome: c.nome, data: c.data, ass: c.ass ? c.ass.chave : '' }; });
    await salvarRegistro('rio', novo ? r.id : r.id, r.data, dados);
    if (navigator.onLine) { busy(true, 'Enviando ao servidor…'); await esperarSync(); busy(false); }
  } finally { busy(false); }
  const salvo = S.registros.find(x => x.id === r.id);
  SUJO = false;
  if (salvo) {
    r.num = salvo.dados.num; r.ano = salvo.dados.ano;
    r._reg = { criadoPor: salvo.criadoPor, atualizadoPor: salvo.atualizadoPor, atualizado: salvo.atualizado, pendente: salvo._pendente, criadoPorId: salvo.criadoPorId };
  }
  if (silent === true) return true;
  renderRio();
  const enviado = salvo && !salvo._pendente;
  dialogo(`<h3 style="margin-top:0">RIO ${enviado ? numStr(r) + ' salvo ✔' : 'salvo no aparelho ✔'}</h3>
   <p>${enviado ? 'Enviado ao servidor.' : 'Ele será enviado e receberá o número definitivo assim que houver internet.'}</p>
   <div class="dlgbar"><button id="sL">Voltar à lista</button><button id="sN">Continuar editando</button><button class="pri" id="sP">📄 Baixar PDF</button></div>`, fim => {
    $('#sL').onclick = () => { fim(); rioLista(); }; $('#sN').onclick = () => fim(); $('#sP').onclick = () => { fim(); baixarPdf(CUR); };
  });
  return true;
}

/* ---------- relatório no modelo RIO (tela, impressão e PDF) ---------- */
const ck = v => `<span class="ck">${v ? '✕' : ''}</span>`;
function montaRelatorio(r) {
  const cfg = S.cfg || {};
  const head = `<table class="pt"><tr><td rowspan="2" style="width:24%;text-align:center;vertical-align:middle"><img src="img/logo.png" style="height:46px"></td>
   <td style="width:58%"><b>DOCUMENTO DE REFERÊNCIA:</b><div style="text-align:center">${esc(cfg.rio_doc) || '&nbsp;'}</div></td><td><b>REV.</b><div style="text-align:center;font-weight:bold">${esc(cfg.rio_rev)}</div></td></tr>
   <tr><td colspan="2"><b>TÍTULO:</b><div style="text-align:center">RELATÓRIO DE INVESTIGAÇÃO DE OCORRÊNCIA – RIO</div></td></tr></table>`;
  const disp = (r.disposicao || []).filter(d => d.item || d.resp || d.prazo);
  const ci = (r.causasI || []).filter(Boolean), cb = (r.causasB || []).filter(Boolean), nC = Math.max(ci.length, cb.length, 3);
  const pl = rioPlano(r);
  const sig = k => r.com[k].ass && r.com[k].ass.src ? `<img class="psig" src="${r.com[k].ass.src}"><br>` : '';
  const com = (a, b, la, lb) => `<tr><td colspan="2" class="g">${la}</td><td colspan="2" class="g">${lb}</td></tr>
   <tr><td style="height:46px;vertical-align:middle">${fmtD(r.com[a].data)}</td><td style="text-align:center">${sig(a)}${esc(r.com[a].nome)}</td><td style="vertical-align:middle">${fmtD(r.com[b].data)}</td><td style="text-align:center">${sig(b)}${esc(r.com[b].nome)}</td></tr>
   <tr><td class="g">DATA</td><td class="g">NOME / ASSINATURA</td><td class="g">DATA</td><td class="g">NOME / ASSINATURA</td></tr>`;
  const fotos = (r.fotos || []).filter(f => f.src);
  return `<div class="rel"><div class="pg">${head}
  <table class="pt"><tr><td style="width:58%"><b>EMPRESA:</b> ${esc(r.empresa)}</td><td><b>ABERTURA:</b> ${fmtD(r.abertura)}</td><td style="width:22%"><b>RIO Nº:</b> ${numStr(r)}</td></tr>
   <tr><td colspan="2"><b>SUBCONTRATADA – NOME:</b> ${esc(r.subcontratada)}</td><td>${ck(r.parceiro)}PARCEIRO</td></tr>
   <tr><td colspan="3"><b>TIPO DA OCORRÊNCIA:</b> &nbsp; ${TIPO_OC.map(t => ck(r.tipoOcorr === t) + t.toUpperCase()).join(' &nbsp; &nbsp; ')}</td></tr></table>
  <table class="pt"><tr><td style="width:16%"><b>TIPO DE ACIDENTE:</b></td>${TIPO_AC.map(t => `<td>${ck((r.tipoAcid || []).includes(t))}${t.toUpperCase()}</td>`).join('')}</tr></table>
  <table class="pt"><tr><td style="width:30%"><b>CLASSIFICAÇÃO DE ACIDENTE PESSOAL:</b></td>${CLASSIF.map(t => `<td>${ck(r.classif === t)}${t.toUpperCase()}</td>`).join('')}</tr></table>
  <table class="pt"><tr><td colspan="4"><b>NOME DO INTEGRANTE ENVOLVIDO:</b> ${esc(r.nome)}</td></tr>
   <tr><td><b>MATRÍCULA:</b> ${esc(r.matricula)}</td><td><b>SEXO:</b> ${ck(r.sexo === 'Masc.')}MASC. ${ck(r.sexo === 'Fem.')}FEM.</td><td><b>IDADE:</b> ${esc(r.idade)}</td><td><b>ESTADO CIVIL:</b> ${esc(r.estadoCivil)}</td></tr>
   <tr><td colspan="2"><b>CARGO/FUNÇÃO:</b> ${esc(r.cargo)}</td><td colspan="2"><b>ÁREA/SETOR:</b> ${esc(r.area)}</td></tr>
   <tr><td colspan="2"><b>DATA DE ADMISSÃO:</b> ${esc(r.admissao)}</td><td colspan="2"><b>TEMPO DE CARGO/FUNÇÃO:</b> ${esc(r.tempoCargo)}</td></tr>
   <tr><td colspan="2"><b>NOME DO LÍDER / SUPERVISOR:</b> ${esc(r.lider)}</td><td colspan="2"><b>FONTE / NATUREZA DA LESÃO:</b> ${esc(r.fonte)}</td></tr></table>
  <table class="pt"><tr><td colspan="3" class="h">DESCRIÇÃO / CARACTERIZAÇÃO DA OCORRÊNCIA</td></tr>
   <tr><td><b>DATA DA OCORRÊNCIA:</b> ${fmtD(r.data)}</td><td><b>HORA:</b> ${esc(r.hora)}</td><td><b>DIA DA SEMANA:</b> ${esc(r.diaSemana || diaSem(r.data))}</td></tr>
   <tr><td colspan="3"><b>LOCAL:</b> ${esc(r.local)}</td></tr>
   <tr><td colspan="3" style="height:50px"><b>Descrição da ocorrência:</b> ${esc(r.descricao).replace(/\n/g, '<br>')}</td></tr></table>
  <table class="pt"><tr><td colspan="3" class="h">AÇÃO DE DISPOSIÇÃO</td></tr><tr><td class="g" style="width:55%">ITEM</td><td class="g">RESPONSÁVEL</td><td class="g" style="width:20%">PRAZO</td></tr>
   ${(disp.length ? disp : [{}, {}]).map(d => `<tr><td style="height:18px">${esc(d.item)}</td><td style="text-align:center">${esc(d.resp)}</td><td style="text-align:center">${esc(d.prazo)}</td></tr>`).join('')}</table>
  <table class="pt"><tr><td class="h">REGISTROS FOTOGRÁFICOS</td></tr><tr><td>${fotos.length ? `<div class="pph">${fotos.map(f => `<img src="${f.src}">`).join('')}</div>` : '&nbsp;'}</td></tr></table>
  <table class="pt"><tr><td colspan="2" class="h">SAÚDE</td></tr>
   <tr><td style="width:36%" rowspan="3"><b>LOCALIZAÇÃO DA LESÃO – PARTE(S) DO CORPO:</b> ${esc(r.partes)}<div class="pbody"><img src="img/corpo.png">${(r.marcas || []).map(m => `<span class="mk" style="left:${+m.x}%;top:${+m.y}%"></span>`).join('')}</div></td>
    <td><b>HOSPITALIZADO?</b><br><br>${['Sim', 'Não', 'Não se aplica'].map(t => ck(r.hospitalizado === t) + t.toUpperCase()).join(' &nbsp; &nbsp; ')}</td></tr>
   <tr><td style="height:50px"><b>TIPO DE LESÃO:</b> ${esc(r.tipoLesao)}</td></tr><tr><td></td></tr></table>
  </div>
  <div class="pg pg2">${head}
  <table class="pt"><tr><td colspan="2" class="h">ANÁLISE DAS CAUSAS IMEDIATAS E BÁSICAS ENVOLVIDAS</td></tr>
   <tr><td class="g" style="text-align:left">Causas imediatas: qual situação ou condição estava imediatamente envolvida ou poderia ter causado o evento?</td><td class="g" style="text-align:left">Causas básicas: identificar as falhas de controle.</td></tr>
   ${Array.from({ length: nC }, (_, i) => `<tr><td style="height:24px">${esc(ci[i] || '')}</td><td>${esc(cb[i] || '')}</td></tr>`).join('')}
   <tr><td colspan="2" class="g" style="text-align:left">Valoração do custo do acidente: <span style="font-weight:normal">${esc(r.custo)}</span></td></tr></table>
  <table class="pt"><tr><td class="g">Alerta de SST?</td><td class="g">Necessária análise de abrangência?</td><td class="g">Necessário utilizar ferramenta específica de investigação?</td></tr>
   <tr>${['alertaSMS', 'abrangencia', 'ferramenta'].map(k => `<td style="text-align:center">${ck(r[k] === 'Sim')}SIM ${ck(r[k] === 'Não')}NÃO</td>`).join('')}</tr></table>
  <table class="pt"><colgroup><col style="width:44%"><col style="width:12%"><col style="width:12%"><col style="width:20%"><col style="width:12%"></colgroup><tr><td colspan="5" class="h">PLANO DE AÇÃO</td></tr>
   <tr><td class="g" style="text-align:left">Ações corretivas / preventivas para prevenir a recorrência e eliminar as causas básicas</td><td class="g">Início</td><td class="g">Término</td><td class="g">Responsável</td><td class="g">Status</td></tr>
   ${(pl.length ? pl : [{}, {}]).map(a => `<tr><td style="height:24px">${esc(a.acao)}</td><td style="text-align:center">${fmtD(a.inicio)}</td><td style="text-align:center">${fmtD(a.termino)}</td><td>${esc(a.resp)}</td><td style="text-align:center">${esc(a.status || '')}</td></tr>`).join('')}</table>
  <table class="pt"><colgroup><col style="width:12%"><col style="width:38%"><col style="width:12%"><col style="width:38%"></colgroup><tr><td colspan="4" class="h">COMISSÃO DA INVESTIGAÇÃO</td></tr>
   ${com('tec', 'cipa', 'TÉCNICO DE SEGURANÇA:', 'CIPA:')}${com('lider', 'colab', 'LÍDER:', 'COLABORADOR:')}</table>
  </div></div>`;
}
function imprimir(html) { $('#print').innerHTML = html; setTimeout(() => window.print(), 400); }
function libPdf() {
  return window.html2pdf ? Promise.resolve() : new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = 'lib/html2pdf.bundle.min.js';
    s.onload = ok; s.onerror = () => no(Error('Gerador de PDF indisponível. Use Imprimir › Salvar como PDF.')); document.head.appendChild(s);
  });
}
async function baixarPdf(r) {
  busy(true, 'Gerando PDF…'); const w = document.createElement('div');
  try {
    await libPdf();
    w.style.cssText = 'position:fixed;left:-12000px;top:0;width:194mm;background:#fff'; w.innerHTML = montaRelatorio(r); document.body.appendChild(w);
    await Promise.all([...w.querySelectorAll('img')].map(i => i.complete ? 1 : new Promise(z => { i.onload = i.onerror = z; })));
    const nome = 'RIO_' + numStr(r).replace('/', '-') + '_' + String(r.empresa || '').replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf';
    await html2pdf().set({ margin: [8, 8, 8, 8], filename: nome, image: { type: 'jpeg', quality: 0.92 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0 },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css'], before: '.pg2', avoid: 'tr' } }).from(w.firstChild).save();
    toast('PDF baixado: ' + nome);
  } catch (e) { toast(e.message || 'Erro ao gerar o PDF', 5000); }
  finally { w.remove(); busy(false); }
}

/* ---------- configurações do relatório (administrador) ---------- */
function cfgRio() {
  dialogo(`<h3 style="margin-top:0">Configurações do RIO</h3>
   <div class="f" style="margin-bottom:10px"><label>Documento de referência (cabeçalho do relatório)</label><input id="cD" value="${esc((S.cfg || {}).rio_doc)}" placeholder="Ex.: PR-ROMSEG-SST-001"></div>
   <div class="f"><label>Revisão</label><input id="cR" value="${esc((S.cfg || {}).rio_rev)}"></div>
   <div class="dlgbar"><button id="cC">Fechar</button><button class="pri" id="cS">Salvar</button></div>`, fim => {
    $('#cC').onclick = () => fim();
    $('#cS').onclick = async () => { try { S.cfg = await call('Salvando…', 'salvarConfig', S.token, { rio_doc: $('#cD').value.trim(), rio_rev: $('#cR').value.trim() }); await kv.set('cfg', S.cfg); fim(); toast('Configuração salva ✔'); } catch (e) { } };
  });
}

/* ===================== CONTROLE DE VALIDADES ===================== */
const DOCS_PADRAO = [
  ['PGR - Programa de Gerenciamento de Risco', 24], ['PCMSO - Programa de Controle Médico Ocupacional', 12],
  ['LTCAT - Laudo Técnico das Condições do Ambiente de Trabalho', 0], ['Laudo de Periculosidade', 12], ['Laudo de Insalubridade', 0],
  ['AET - Análise Ergonômica do Trabalho', 0], ['Laudo de Ruído Ambiental', 0], ['AVCB - Auto de Vistoria do Corpo de Bombeiros', 12],
  ['CIPA - Comissão Interna de Prevenção de Acidentes e Assédio', 12], ['Brigada de Incêndio', 12]
].map(d => ({ nome: d[0], meses: d[1] }));
const INDET = 'Indeterminada – condicionada à manutenção das condições avaliadas';
const DOCS = () => { try { const d = JSON.parse((S.cfg || {}).validade_docs || ''); if (Array.isArray(d) && d.length) return d; } catch (e) { } return DOCS_PADRAO; };
function addMeses(iso, n) {
  const [y, m, d] = iso.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1));
  const ult = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, ult)); return t.toISOString().slice(0, 10);
}
const addDias = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const difDias = (a, b) => Math.round((Date.parse(b + 'T12:00Z') - Date.parse(a + 'T12:00Z')) / 864e5);
const ST_VAL = {
  vencido: ['s-nc', x => `Vencido há ${-x.dias} dia(s)`], avencer: ['s-ab', x => x.dias ? `Vence em ${x.dias} dia(s)` : 'Vence hoje'],
  ok: ['s-ok', () => 'Em dia'], indet: ['s-pe', () => 'Indeterminada'], na: ['s-na', () => 'Não se aplica'], sem: ['s-na', () => 'Sem registro']
};
const tagVal = x => `<span class="tag ${ST_VAL[x.st][0]}">${ST_VAL[x.st][1](x)}</span>`;

/* Situação de cada documento de uma empresa (vale o registro de emissão mais recente) */
function validadesDe(empId) {
  const ult = {};
  S.registros.forEach(r => {
    if (r.empresa !== empId || r.modulo !== 'validade' || r.excluido) return;
    const k = r.dados.doc, o = ult[k];
    if (!o || (r.dados.emissao || '') > (o.dados.emissao || '') || ((r.dados.emissao || '') === (o.dados.emissao || '') && r.criado > o.criado)) ult[k] = r;
  });
  const nomes = DOCS().map(d => d.nome); Object.keys(ult).forEach(k => { if (!nomes.includes(k)) nomes.push(k); });
  const h = hoje(), lim = addDias(h, 30);
  return nomes.map(nome => {
    const doc = DOCS().find(d => d.nome === nome) || { nome, meses: 0 }, r = ult[nome], d = r ? r.dados : null;
    let st = 'sem', dias = null;
    if (d) {
      if (d.naoAplica) st = 'na';
      else if (!d.vencimento) st = 'indet';
      else { dias = difDias(h, d.vencimento); st = d.vencimento < h ? 'vencido' : d.vencimento <= lim ? 'avencer' : 'ok'; }
    }
    return { doc, r, d, st, dias, empresa: empId };
  });
}
/* Vencidos e a vencer de todas as empresas (para o mural) */
function alertasValidade() {
  const emps = new Set(S.registros.filter(r => r.modulo === 'validade' && !r.excluido).map(r => r.empresa));
  const out = [];
  emps.forEach(id => { if (empresa(id)) validadesDe(id).forEach(x => { if (x.st === 'vencido' || x.st === 'avencer') out.push(x); }); });
  return out.sort((a, b) => a.d.vencimento.localeCompare(b.d.vencimento));
}

function validades() {
  VIEW = validades; SUJO = false;
  const v = validadesDe(S.empresaId);
  $('#view').innerHTML = topo('Controle de validades') + `
   <p class="hint" style="margin-top:-6px">${esc(nomeEmp(empresa(S.empresaId)))} · alerta a partir de 30 dias antes do vencimento. Toque no documento para registrar uma emissão.</p>
   <div class="cards">${[['vencido', 'Vencidos', 'alert'], ['avencer', 'A vencer (30 dias)', 'alert'], ['ok', 'Em dia', ''], ['sem', 'Sem registro', '']].map(([k, l, c]) => { const n = v.filter(x => x.st === k).length; return `<div class="card ${n && c ? c : ''}"><b>${n}</b><span>${l}</span></div>`; }).join('')}</div>
   <div style="overflow:auto"><table class="list"><thead><tr><th>Documento</th><th>Emissão</th><th>Vencimento</th><th>Situação</th></tr></thead><tbody>
   ${v.map((x, i) => `<tr class="cl" data-i="${i}"><td><b>${esc(x.doc.nome)}</b><br><span class="hint">${x.doc.meses ? 'Validade: ' + x.doc.meses + ' meses' : 'Validade indeterminada'}</span>${x.r && x.r._pendente ? ' <span class="tag s-na">⏳</span>' : ''}</td>
     <td style="white-space:nowrap">${x.d && !x.d.naoAplica ? fmtD(x.d.emissao) : '—'}</td>
     <td style="white-space:nowrap">${x.d && !x.d.naoAplica ? (x.d.vencimento ? fmtD(x.d.vencimento) : '<span class="hint">Indeterminada</span>') : '—'}</td><td>${tagVal(x)}</td></tr>`).join('')}
   </tbody></table></div>`;
  ligaVolta();
  $$('tr[data-i]').forEach(tr => tr.onclick = () => validadeForm(v[+tr.dataset.i].doc.nome));
  window.scrollTo(0, 0);
}
function validadeForm(nome, editId) {
  VIEW = null; SUJO = false;
  const doc = DOCS().find(d => d.nome === nome) || { nome, meses: 0 };
  const hist = S.registros.filter(r => r.empresa === S.empresaId && r.modulo === 'validade' && !r.excluido && r.dados.doc === nome)
    .sort((a, b) => (b.dados.emissao || '').localeCompare(a.dados.emissao || '') || b.criado.localeCompare(a.criado));
  const ed = editId ? hist.find(r => r.id === editId) : null, d = ed ? ed.dados : {};
  const pode = ed ? podeEditar(ed) : perm().lancar;
  $('#view').innerHTML = topo(doc.nome) + `<form id="fV"><div class="sec"><h2>${ed ? 'Corrigir registro' : 'Registrar emissão'}</h2><div class="in">
   <div class="c12 hint">${esc(nomeEmp(empresa(S.empresaId)))} · ${doc.meses ? `Validade de ${doc.meses} meses: o vencimento é calculado pela data de emissão.` : 'Validade indeterminada.'}</div>
   <div class="f c4"><label>Data de emissão *</label><input type="date" name="emissao" value="${esc(d.emissao)}"></div>
   <div class="f c4"><label>Vencimento</label><input id="venc" readonly value="${esc(d.vencimento ? fmtD(d.vencimento) : '')}" placeholder="${doc.meses ? 'Informe a emissão' : 'Indeterminada'}"></div>
   <div class="f c4"><label>Responsável / elaborado por</label><input name="responsavel" value="${esc(d.responsavel)}"></div>
   <div class="f c12"><label>Observações</label><textarea name="obs">${esc(d.obs != null ? d.obs : doc.meses ? '' : INDET)}</textarea></div>
   <div class="f c12"><div class="opts"><label><input type="checkbox" name="naoAplica" ${d.naoAplica ? 'checked' : ''}>Este documento não se aplica a esta empresa</label></div></div>
  </div></div>
  <div class="formbar">${ed && perm().excluir ? '<button type="button" class="dan" id="bDel">Excluir registro</button>' : ''}<div style="flex:1"></div><button type="button" id="bV">Voltar</button>${pode ? '<button class="pri">Salvar</button>' : ''}</div></form>
  ${hist.length ? `<div class="grp">Histórico</div><table class="list"><tbody>${hist.map(r => `<tr class="cl" data-id="${esc(r.id)}"><td>${r.dados.naoAplica ? 'Não se aplica' : 'Emissão ' + fmtD(r.dados.emissao)}${r.dados.vencimento ? ' · vence ' + fmtD(r.dados.vencimento) : ''}<br><span class="hint">${esc(r.criadoPor)}${r.dados.obs ? ' · ' + esc(r.dados.obs) : ''}</span></td><td style="text-align:right">${r.id === editId ? '<b>editando</b>' : '✏️'}</td></tr>`).join('')}</tbody></table>` : ''}`;
  const f = $('#fV');
  const calc = () => { $('#venc').value = f.naoAplica.checked ? '' : doc.meses && f.emissao.value ? fmtD(addMeses(f.emissao.value, doc.meses)) : doc.meses ? '' : 'Indeterminada'; };
  calc(); f.oninput = () => { SUJO = true; calc(); };
  if (!pode) $$('#fV input,#fV textarea').forEach(x => x.disabled = true);
  ligaVolta(validades); $('#bV').onclick = () => sairTela(validades);
  $$('tr[data-id]').forEach(tr => tr.onclick = () => sairTela(() => validadeForm(nome, tr.dataset.id)));
  f.onsubmit = async e => {
    e.preventDefault();
    const na = f.naoAplica.checked, em = f.emissao.value;
    if (!na && !/^\d{4}-\d{2}-\d{2}$/.test(em)) return toast('Informe a data de emissão.');
    const dados = { doc: doc.nome, meses: doc.meses, emissao: na ? '' : em, vencimento: !na && doc.meses ? addMeses(em, doc.meses) : '', responsavel: f.responsavel.value.trim(), obs: f.obs.value.trim(), naoAplica: na };
    await salvarRegistro('validade', ed && ed.id, em || hoje(), dados);
    SUJO = false; toast('Validade registrada ✔'); validades();
  };
  if ($('#bDel')) $('#bDel').onclick = async () => { if (!(await confirma('Excluir este registro?', 'Excluir'))) return; await excluirRegistro(ed); SUJO = false; validades(); };
  window.scrollTo(0, 0);
}
/* Administrador: lista de documentos e prazos */
function docsConfig() {
  if (!isAdm()) return mural();
  VIEW = null;
  const lista = DOCS().map(d => Object.assign({}, d));
  const draw = () => {
    $('#view').innerHTML = topo('Documentos e prazos') + `<div class="sec"><h2>Controle de validades</h2><div style="padding:14px">
     <p class="hint">Prazo em meses. Use 0 para validade indeterminada (registra só a data de emissão).</p>
     <table class="list"><thead><tr><th>Documento</th><th style="width:110px">Meses</th><th style="width:40px"></th></tr></thead><tbody>
     ${lista.map((d, i) => `<tr><td><input data-i="${i}" data-c="nome" value="${esc(d.nome)}"></td><td><input type="number" min="0" data-i="${i}" data-c="meses" value="${d.meses}"></td><td><button class="sm dan" data-del="${i}">✕</button></td></tr>`).join('')}
     </tbody></table><div class="toolbar" style="margin-top:10px"><button id="bAdd">+ Documento</button><div class="sp"></div><button class="pri" id="bSv">Salvar</button></div></div></div>`;
    ligaVolta(mural);
    $$('[data-c]').forEach(el => el.oninput = () => { lista[+el.dataset.i][el.dataset.c] = el.dataset.c === 'meses' ? Math.max(0, parseInt(el.value) || 0) : el.value; });
    $$('[data-del]').forEach(b => b.onclick = () => { lista.splice(+b.dataset.del, 1); draw(); });
    $('#bAdd').onclick = () => { lista.push({ nome: '', meses: 12 }); draw(); };
    $('#bSv').onclick = async () => {
      const ok = lista.filter(d => d.nome.trim()).map(d => ({ nome: d.nome.trim(), meses: +d.meses || 0 }));
      try { S.cfg = await call('Salvando…', 'salvarConfig', S.token, { validade_docs: JSON.stringify(ok) }); await kv.set('cfg', S.cfg); } catch (e) { return; }
      toast('Lista de documentos salva ✔'); mural();
    };
  };
  draw();
}

/* ===================== CRONOGRAMA SEMANAL ===================== */
const ATIVIDADES = ['DDS', 'Treinamento', 'Check list inspeção semestral', 'Check list mensal posto', 'Levantamento/atualização de PGR', 'Auditoria',
  'Eleição CIPA', 'Investigação de acidente', 'Reunião com o cliente', 'Outros'];
const TURNOS = ['Manhã', 'Tarde', 'Dia todo'];
const CORES = ['#c62828', '#2e9d3a', '#c79a00', '#1d4f91', '#7b3fa0', '#00838f'];
const SEMANA = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];
const segunda = iso => { const [y, m, d] = iso.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d)), w = (t.getUTCDay() + 6) % 7; return addDias(iso, -w); };
const tecnicos = () => S.usuarios.filter(u => u.perfil === 'Técnico' && u.ativo === 'Sim').sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
const corTec = id => { const i = tecnicos().findIndex(u => u.id === id); return i < 0 ? '#5d6b66' : CORES[i % CORES.length]; };
const nomeUsr = id => (S.usuarios.find(u => u.id === id) || {}).nome || (id === (S.user || {}).id ? S.user.nome : '—');
const agenda = () => S.registros.filter(r => r.modulo === 'agenda' && !r.excluido);
const podeAgenda = r => perm().agenda === true || (perm().agenda === 'atribuidas' && (!r || r.dados.tecnico === S.user.id));
const ondeVisita = d => [(d.empresas || []).map(id => nomeEmp(empresa(id))).join(' / '), d.local].filter(Boolean).join(' – ') || '—';
const ativPrev = d => (d.atividades || (d.atividade ? [d.atividade] : []));
const ST_ICONE = { 'Realizada': '✔ ', 'Não realizada': '✖ ', 'Realizada em outra empresa': '↪ ' };
const classeSt = st => st === 'Realizada' ? 'feita' : st === 'Não realizada' ? 'nao' : st === 'Realizada em outra empresa' ? 'outra' : '';
function resumoConf(d) {
  if (d.status === 'Realizada') return 'Realizada' + ((d.realizadas || []).length ? ': ' + d.realizadas.join(', ') : '');
  if (d.status === 'Realizada em outra empresa') return 'Foi em ' + nomeEmp(empresa(d.empresaRealizada)) + ((d.realizadas || []).length ? ': ' + d.realizadas.join(', ') : '');
  if (d.status === 'Não realizada') return 'Não realizada' + (d.justificativa ? ' – ' + d.justificativa : '');
  return '';
}
let CW = '';

function visitaBox(r, compacto) {
  const d = r.dados, aviso = !d.tecnico;
  const ativ = d.status && d.status !== 'Prevista' && (d.realizadas || []).length ? d.realizadas : ativPrev(d);
  const outra = d.status === 'Realizada em outra empresa' ? `<span class="out">↪ ${esc(nomeEmp(empresa(d.empresaRealizada)))}</span>` : '';
  return `<div class="vis ${classeSt(d.status)}" data-v="${esc(r.id)}"><b>${ST_ICONE[d.status] || ''}${esc(aviso ? (d.obs || d.local || '') : ondeVisita(d))}</b>${outra}${!aviso && (ativ.length || d.detalhe) ? `<span>${esc(ativ.concat(d.detalhe ? [d.detalhe] : []).join(' · '))}</span>` : ''}${!aviso && d.obs ? `<small>${esc(d.obs)}</small>` : ''}${compacto ? '' : r._pendente ? '<i>⏳</i>' : ''}</div>`;
}
function cronograma() {
  VIEW = cronograma; SUJO = false;
  CW = CW || segunda(hoje());
  const dias = SEMANA.map((n, i) => ({ n, iso: addDias(CW, i) })), fim = dias[4].iso;
  const sem = agenda().filter(r => r.dados.data >= CW && r.dados.data <= fim);
  const ids = tecnicos().map(u => u.id); sem.forEach(r => { if (r.dados.tecnico && !ids.includes(r.dados.tecnico)) ids.push(r.dados.tecnico); });
  const cel = (iso, tec, turno) => sem.filter(r => r.dados.data === iso && r.dados.tecnico === tec && (r.dados.turno === turno || (turno === 'Manhã' && r.dados.turno === 'Dia todo'))).map(r => visitaBox(r)).join('');
  const gere = perm().agenda === true;
  $('#view').innerHTML = topo('Cronograma semanal') + `
   <div class="toolbar"><button id="wA">◀</button><b style="min-width:150px;text-align:center">${fmtD(CW)} a ${fmtD(fim)}</b><button id="wP">▶</button><button id="wH">Hoje</button>
    <div class="sp"></div>${gere ? '<button id="wC">Copiar semana anterior</button><button class="pri" id="wN">+ Visita / aviso</button>' : ''}<button id="wI">🖨</button></div>
   <div style="overflow:auto"><table class="crono"><colgroup><col style="width:96px"><col style="width:58px">${dias.map(() => '<col>').join('')}</colgroup><thead><tr><th colspan="2"></th>${dias.map(d => `<th class="${d.iso === hoje() ? 'hj' : ''}">${fmtD(d.iso).slice(0, 5)}<br>${d.n}</th>`).join('')}</tr></thead><tbody>
    <tr class="av"><td colspan="2">Avisos</td>${dias.map(d => `<td data-d="${d.iso}" data-t="" data-tu="Aviso">${sem.filter(r => r.dados.data === d.iso && !r.dados.tecnico).map(r => visitaBox(r)).join('')}</td>`).join('')}</tr>
    ${ids.map(id => ['Manhã', 'Tarde'].map((tu, k) => `<tr>${k ? '' : `<td rowspan="2" class="tec" style="background:${corTec(id)}">${esc(nomeUsr(id))}</td>`}<td class="tu">${tu}</td>
      ${dias.map(d => `<td data-d="${d.iso}" data-t="${esc(id)}" data-tu="${tu}">${cel(d.iso, id, tu)}</td>`).join('')}</tr>`).join('')).join('')}
   </tbody></table></div>
   ${ids.length ? '' : '<p class="hint">Nenhum usuário com perfil Técnico ativo. Cadastre ou aprove as técnicas em Usuários e perfis.</p>'}
   <p class="hint">${gere ? 'Toque num espaço vazio para lançar; toque numa visita para alterar.' : 'Toque na sua visita para confirmar se foi realizada.'} ✔ realizada · ✖ não realizada · ↪ foi em outra empresa</p>`;
  ligaVolta(mural);
  $('#wA').onclick = () => { CW = addDias(CW, -7); cronograma(); }; $('#wP').onclick = () => { CW = addDias(CW, 7); cronograma(); };
  $('#wH').onclick = () => { CW = segunda(hoje()); cronograma(); };
  if ($('#wN')) $('#wN').onclick = () => agendaForm(null, { data: hoje() >= CW && hoje() <= fim ? hoje() : CW, turno: 'Manhã', tecnico: '' });
  if ($('#wC')) $('#wC').onclick = copiarSemana;
  $('#wI').onclick = () => imprimir(`<style>@page{size:A4 landscape;margin:8mm}</style><div class="rel"><h2 style="color:#245b43;margin:0 0 8px">Cronograma semanal – ${fmtD(CW)} a ${fmtD(fim)}</h2>${$('table.crono').outerHTML}</div>`);
  $$('.crono td[data-d]').forEach(td => td.onclick = e => {
    const v = e.target.closest('[data-v]');
    if (v) return abrirVisita(S.registros.find(r => r.id === v.dataset.v));
    const pre = { data: td.dataset.d, turno: td.dataset.tu === 'Aviso' ? 'Aviso' : td.dataset.tu, tecnico: td.dataset.t };
    if (gere) agendaForm(null, pre);
  });
  window.scrollTo(0, 0);
}
async function copiarSemana() {
  const ant = addDias(CW, -7), fimAnt = addDias(ant, 4);
  const lista = agenda().filter(r => r.dados.data >= ant && r.dados.data <= fimAnt);
  if (!lista.length) return toast('A semana anterior não tem visitas.');
  const ja = agenda().filter(r => r.dados.data >= CW && r.dados.data <= addDias(CW, 4)).length;
  if (!(await confirma(`Copiar ${lista.length} visita(s)/aviso(s) da semana de ${fmtD(ant)} para esta semana?${ja ? ` Esta semana já tem ${ja} lançamento(s); eles serão mantidos.` : ''}`, 'Copiar'))) return;
  busy(true, 'Copiando…');
  try { for (const r of lista) { const d = Object.assign({}, r.dados, { data: addDias(r.dados.data, 7), status: 'Prevista', motivo: '', realizadas: [], justificativa: '', empresaRealizada: '', confirmadoPor: '', confirmadoEm: '' }); await salvarRegistro('agenda', null, d.data, d, '*', true); } }
  finally { busy(false); }
  sincronizar(); toast('Semana copiada ✔'); cronograma();
}
/* Toque numa visita: quem monta o cronograma edita; a técnica confirma a dela; os demais só veem */
function abrirVisita(r) {
  if (!r) return;
  if (perm().agenda === true) return agendaForm(r);
  if (r.dados.tecnico === S.user.id) return confirmarVisita(r);
  verVisita(r);
}
function verVisita(r) {
  const d = r.dados;
  dialogo(`<h3 style="margin-top:0">${d.tecnico ? 'Visita' : 'Aviso'} – ${fmtD(d.data)}${d.tecnico ? ' · ' + esc(d.turno) : ''}</h3>
   ${d.tecnico ? `<p><b>${esc(nomeUsr(d.tecnico))}</b><br>${esc(ondeVisita(d))}</p><p class="hint">Previsto: ${esc(ativPrev(d).join(', ') || '—')}</p>` : ''}
   ${d.obs || d.local ? `<p>${esc(d.obs || d.local)}</p>` : ''}${resumoConf(d) ? `<p><b>${esc(resumoConf(d))}</b></p>` : ''}
   <div class="dlgbar"><button id="vF">Fechar</button></div>`, fim => { $('#vF').onclick = () => fim(); });
}
const chkAtiv = (nome, marcadas) => `<div class="opts">${ATIVIDADES.map(a => `<label><input type="checkbox" name="${nome}" value="${esc(a)}" ${(marcadas || []).includes(a) ? 'checked' : ''}>${esc(a)}</label>`).join('')}</div>`;

/* Programação (administrador e secretária) */
function agendaForm(r, pre) {
  const d = r ? r.dados : Object.assign({ data: hoje(), turno: 'Manhã', tecnico: '', empresas: [], atividades: [], obs: '', status: 'Prevista' }, pre || {});
  const emps = (d.empresas || []).slice();
  const aviso = d.turno === 'Aviso' || (r && !d.tecnico);
  dialogo(`<h3 style="margin-top:0">${r ? (aviso ? 'Aviso' : 'Visita programada') : 'Programar no cronograma'}</h3>
   <div class="in2">
    <div class="f"><label>Data</label><input type="date" id="aD" value="${esc(d.data)}"></div>
    <div class="f"><label>Turno</label><select id="aT">${TURNOS.concat(['Aviso']).map(t => `<option value="${t}" ${(aviso ? 'Aviso' : d.turno) === t ? 'selected' : ''}>${t === 'Aviso' ? 'Aviso geral (sem técnica)' : t}</option>`).join('')}</select></div>
    <div class="f" id="wTec"><label>Técnica</label><select id="aU">${tecnicos().concat(d.tecnico && !tecnicos().some(u => u.id === d.tecnico) ? [{ id: d.tecnico, nome: nomeUsr(d.tecnico) }] : []).map(u => `<option value="${esc(u.id)}" ${d.tecnico === u.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('') || '<option value="">(sem técnicas cadastradas)</option>'}</select></div>
    <div class="f" id="wEmp"><label>Empresa(s)</label><div id="chips"></div><input id="aQ" placeholder="Buscar empresa para incluir…" autocomplete="off"><div id="aRes"></div></div>
    <div class="f" id="wAt"><label>Atividades previstas</label>${chkAtiv('aAt', ativPrev(d))}</div>
    <div class="f"><label id="lObs">Observação</label><textarea id="aO" style="min-height:60px">${esc(d.obs || d.local || '')}</textarea></div>
    ${r && resumoConf(d) ? `<div class="aviso" style="margin:0"><b>Confirmação da técnica:</b> ${esc(resumoConf(d))}</div>` : ''}
   </div>
   <div class="dlgbar">${r ? '<button class="dan" id="aE">Excluir</button>' : ''}<div style="flex:1"></div><button id="aF">Fechar</button>${r && !aviso ? '<button id="aC">Confirmar realização</button>' : ''}<button class="pri" id="aSv">Salvar</button></div>`, fim => {
    const chips = () => { $('#chips').innerHTML = emps.map((id, i) => `<span class="chip">${esc(nomeEmp(empresa(id)))} <a href="#" data-x="${i}">✕</a></span>`).join(''); $$('#chips [data-x]').forEach(a => a.onclick = e => { e.preventDefault(); emps.splice(+a.dataset.x, 1); chips(); }); };
    chips();
    buscaEmpresa('#aQ', '#aRes', id => { if (!emps.includes(id)) emps.push(id); chips(); });
    const modo = () => { const av = $('#aT').value === 'Aviso'; ['wTec', 'wEmp', 'wAt'].forEach(k => $('#' + k).style.display = av ? 'none' : ''); $('#lObs').textContent = av ? 'Aviso' : 'Observação'; };
    $('#aT').onchange = modo; modo();
    $('#aF').onclick = () => fim();
    if ($('#aC')) $('#aC').onclick = () => { fim(); confirmarVisita(r); };
    if ($('#aE')) $('#aE').onclick = async () => { if (!(await confirma('Excluir esta programação?', 'Excluir'))) return; await excluirRegistro(r); toast('Excluído'); if (VIEW) VIEW(); };
    $('#aSv').onclick = async () => {
      const av = $('#aT').value === 'Aviso', obs = $('#aO').value.trim();
      const n = Object.assign({}, r ? r.dados : {}, { data: $('#aD').value, turno: $('#aT').value, tecnico: av ? '' : $('#aU').value, empresas: av ? [] : emps,
        atividades: av ? [] : $$('input[name=aAt]:checked').map(x => x.value), obs, local: '', detalhe: '', atividade: '', status: (r && r.dados.status) || 'Prevista' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(n.data)) return toast('Informe a data.');
      if (av && !obs) return toast('Escreva o aviso.');
      if (!av && !n.tecnico) return toast('Escolha a técnica.');
      if (!av && !n.empresas.length) return toast('Inclua a empresa.');
      await salvarRegistro('agenda', r && r.id, n.data, n, '*');
      fim(); toast('Cronograma atualizado ✔'); if (VIEW) VIEW();
    };
  });
}
/* Busca de empresa com lista de resultados (usada no cronograma) */
function buscaEmpresa(inp, box, escolhe) {
  $(inp).oninput = () => {
    const q = norm($(inp).value).trim();
    const res = q.length < 2 ? [] : S.empresas.filter(e => norm([e.fantasia, e.razao, e.codigo].join(' ')).includes(q)).slice(0, 6);
    $(box).innerHTML = res.map(e => `<button type="button" class="emp sm2" data-e="${esc(e.id)}">${esc(nomeEmp(e))} <small>${esc(e.cidade || '')}</small></button>`).join('');
    $$(box + ' [data-e]').forEach(b => b.onclick = () => { $(inp).value = ''; $(box).innerHTML = ''; escolhe(b.dataset.e); });
  };
}

/* Confirmação da técnica: foi? quais atividades? se não foi, justificativa ou empresa onde foi */
function confirmarVisita(r) {
  const d = r.dados;
  let resp = d.status === 'Realizada' ? 'sim' : d.status === 'Não realizada' ? 'nao' : d.status === 'Realizada em outra empresa' ? 'outra' : '';
  let outraEmp = d.empresaRealizada || '';
  const marcadas = (d.realizadas || []).length ? d.realizadas : ativPrev(d);
  dialogo(`<h3 style="margin-top:0">Confirmar visita</h3>
   <p style="margin:0 0 4px"><b>${esc(ondeVisita(d))}</b></p>
   <p class="hint" style="margin:0 0 12px">${fmtD(d.data)} · ${esc(d.turno)}${ativPrev(d).length ? ' · Previsto: ' + esc(ativPrev(d).join(', ')) : ''}${d.obs ? '<br>' + esc(d.obs) : ''}</p>
   <div class="f"><label>A visita foi realizada?</label><div class="opts">
    <label><input type="radio" name="cR" value="sim" ${resp === 'sim' ? 'checked' : ''}>Sim, fui</label>
    <label><input type="radio" name="cR" value="nao" ${resp === 'nao' ? 'checked' : ''}>Não fui</label>
    <label><input type="radio" name="cR" value="outra" ${resp === 'outra' ? 'checked' : ''}>Fui em outra empresa</label></div></div>
   <div id="cOutra" class="f" style="margin-top:10px"><label>Empresa onde foi</label><div id="cEmp"></div><input id="cQ" placeholder="Buscar empresa…" autocomplete="off"><div id="cRes"></div></div>
   <div id="cAtiv" class="f" style="margin-top:10px"><label>Atividades realizadas</label>${chkAtiv('cA', marcadas)}</div>
   <div id="cJust" class="f" style="margin-top:10px"><label>Justificativa *</label><textarea id="cJ" style="min-height:60px">${esc(d.justificativa)}</textarea></div>
   <div class="dlgbar"><button id="cF">Cancelar</button><button class="pri" id="cS">Confirmar</button></div>`, fim => {
    const empTxt = () => { $('#cEmp').innerHTML = outraEmp ? `<span class="chip">${esc(nomeEmp(empresa(outraEmp)))}</span>` : ''; };
    const modo = () => {
      resp = ($('input[name=cR]:checked') || {}).value || '';
      $('#cOutra').style.display = resp === 'outra' ? '' : 'none';
      $('#cAtiv').style.display = resp === 'sim' || resp === 'outra' ? '' : 'none';
      $('#cJust').style.display = resp === 'nao' ? '' : 'none';
    };
    $$('input[name=cR]').forEach(x => x.onchange = modo); modo(); empTxt();
    buscaEmpresa('#cQ', '#cRes', id => { outraEmp = id; empTxt(); });
    $('#cF').onclick = () => fim();
    $('#cS').onclick = async () => {
      if (!resp) return toast('Responda se a visita foi realizada.');
      const ativ = $$('input[name=cA]:checked').map(x => x.value), just = $('#cJ').value.trim();
      if (resp === 'nao' && !just) return toast('Escreva a justificativa.');
      if (resp === 'outra' && !outraEmp) return toast('Escolha a empresa onde foi.');
      if (resp !== 'nao' && !ativ.length) return toast('Marque as atividades realizadas.');
      const n = Object.assign({}, d, {
        status: resp === 'sim' ? 'Realizada' : resp === 'nao' ? 'Não realizada' : 'Realizada em outra empresa',
        realizadas: resp === 'nao' ? [] : ativ, justificativa: resp === 'nao' ? just : '', empresaRealizada: resp === 'outra' ? outraEmp : '',
        confirmadoPor: S.user.nome, confirmadoEm: new Date().toISOString()
      });
      await salvarRegistro('agenda', r.id, n.data, n, '*');
      fim(); toast('Visita confirmada ✔'); if (VIEW) VIEW();
    };
  });
}

/* ===================== MURAL DE AVISOS (tela inicial) ===================== */
function mural() {
  if (!S.token) return telaLogin();
  VIEW = mural; SUJO = false;
  $('#empTopo').textContent = 'Mural de avisos';
  const h = hoje(), seg = segunda(h), sex = addDias(seg, 4);
  const sem = agenda().filter(r => r.dados.data >= seg && r.dados.data <= sex).sort((a, b) => a.dados.data.localeCompare(b.dados.data) || (a.dados.turno || '').localeCompare(b.dados.turno || ''));
  const meusHoje = sem.filter(r => r.dados.data === h && r.dados.tecnico === S.user.id);
  const avisos = sem.filter(r => !r.dados.tecnico);
  const val = alertasValidade(), venc = val.filter(x => x.st === 'vencido'), aV = val.filter(x => x.st === 'avencer');
  const atrEmp = {}; S.registros.forEach(r => {
    if (r.excluido || !empresa(r.empresa)) return;
    const conta = a => { if (a && a.status !== 'Concluída' && a.status !== 'Concluida' && a.prazo && a.prazo < h) atrEmp[r.empresa] = (atrEmp[r.empresa] || 0) + 1; };
    if (r.modulo === 'plano') conta(r.dados);
    if (r.modulo === 'rio') (r.dados.plano || []).forEach(p => p.acao && conta({ status: p.status, prazo: p.termino }));
  });
  const linhaVal = x => `<tr class="cl" data-emp="${esc(x.empresa)}" data-go="val"><td><b>${esc(nomeEmp(empresa(x.empresa)))}</b><br><span class="hint">${esc(x.doc.nome)}</span></td><td style="white-space:nowrap">${fmtD(x.d.vencimento)}</td><td>${tagVal(x)}</td></tr>`;
  $('#view').innerHTML = `
   <p class="hello">Olá, <b>${esc(S.user.nome)}</b>. ${new Date(h + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}.</p>
   <div class="toolbar"><button class="pri" id="mEmp">🏢 Escolher empresa</button><button id="mCro">📅 Cronograma</button>${isAdm() ? '<button id="mAdm">⚙ Administração</button>' : ''}</div>
   ${isAdm() && pendUsr() ? `<div class="aviso">👤 ${pendUsr()} cadastro(s) aguardando sua aprovação. <a href="#" id="lUsr">Ver</a></div>` : ''}
   ${S.fila.some(f => f.erro) ? '<div class="erro">⚠ Há alterações que não puderam ser enviadas. <a href="#" id="lPend">Ver detalhes</a></div>' : ''}
   ${avisos.length ? `<div class="mural av">📢 ${avisos.map(r => `<div><b>${esc(SEMANA[difDias(seg, r.dados.data)] || fmtD(r.dados.data))}:</b> ${esc(r.dados.obs || r.dados.local)}</div>`).join('')}</div>` : ''}
   ${meusHoje.length ? `<div class="sec"><h2>Sua agenda de hoje</h2><div style="padding:10px 14px">${meusHoje.map(r => { const d = r.dados; return `<div class="hoje">
     <div><span class="tag s-pe">${esc(d.turno)}</span> <b>${esc(ondeVisita(d))}</b><br><span class="hint">${esc(ativPrev(d).join(' · '))}${d.obs ? ' — ' + esc(d.obs) : ''}</span>${resumoConf(d) ? `<br><span class="tag ${d.status === 'Não realizada' ? 's-nc' : 's-ok'}">${esc(resumoConf(d))}</span>` : ''}</div>
     <div>${(d.empresas || []).map(id => `<button class="pri sm" data-abre="${esc(id)}">Abrir ${esc(nomeEmp(empresa(id)))}</button>`).join(' ')} <button class="sm" data-cf="${esc(r.id)}">${d.status && d.status !== 'Prevista' ? 'Alterar confirmação' : 'Confirmar visita'}</button></div></div>`; }).join('')}</div></div>` : ''}
   <div class="sec"><h2>Cronograma da semana · ${fmtD(seg).slice(0, 5)} a ${fmtD(sex).slice(0, 5)}</h2><div style="padding:6px 14px 12px">
    ${sem.filter(r => r.dados.tecnico).length ? SEMANA.map((n, i) => { const iso = addDias(seg, i), l = sem.filter(r => r.dados.data === iso && r.dados.tecnico); return l.length ? `<div class="dia ${iso === h ? 'hj' : ''}"><b>${n} ${fmtD(iso).slice(0, 5)}</b>${l.map(r => `<div class="li" data-v="${esc(r.id)}"><i style="background:${corTec(r.dados.tecnico)}"></i><span><b>${esc(nomeUsr(r.dados.tecnico))}</b> · ${esc(r.dados.turno)} · ${esc(ondeVisita(r.dados))}${ativPrev(r.dados).length ? ' <span class="hint">(' + esc(ativPrev(r.dados).join(', ')) + ')</span>' : ''}${ST_ICONE[r.dados.status] ? ' ' + ST_ICONE[r.dados.status] : ''}</span></div>`).join('')}</div>` : ''; }).join('') : '<p class="hint">Nenhuma visita programada para esta semana.</p>'}
    <button class="sm" id="mCro2">Ver grade completa</button></div></div>
   <div class="sec"><h2>Documentos vencidos · ${venc.length}</h2>${venc.length ? `<table class="list" style="border:0"><tbody>${venc.map(linhaVal).join('')}</tbody></table>` : '<p class="hint" style="padding:0 14px">Nenhum documento vencido. 👍</p>'}</div>
   <div class="sec"><h2>A vencer nos próximos 30 dias · ${aV.length}</h2>${aV.length ? `<table class="list" style="border:0"><tbody>${aV.map(linhaVal).join('')}</tbody></table>` : '<p class="hint" style="padding:0 14px">Nada vencendo nos próximos 30 dias.</p>'}</div>
   ${Object.keys(atrEmp).length ? `<div class="sec"><h2>Ações atrasadas por empresa</h2><table class="list" style="border:0"><tbody>${Object.keys(atrEmp).sort((a, b) => atrEmp[b] - atrEmp[a]).map(id => `<tr class="cl" data-emp="${esc(id)}" data-go="plano"><td>${esc(nomeEmp(empresa(id)))}</td><td style="text-align:right"><span class="tag s-nc">${atrEmp[id]} atrasada(s)</span></td></tr>`).join('')}</tbody></table></div>` : ''}
   <div class="toolbar" style="margin-top:6px"><button id="mSenha">🔑 Trocar senha</button><button id="mSync">🔄 Sincronização</button><div class="sp"></div><button id="mSair">Sair</button></div>`;
  $('#mEmp').onclick = telaEmpresas; $('#mCro').onclick = $('#mCro2').onclick = () => { CW = segunda(hoje()); cronograma(); };
  if ($('#mAdm')) $('#mAdm').onclick = administracao;
  if ($('#lUsr')) $('#lUsr').onclick = e => { e.preventDefault(); abrirUsuarios(); };
  if ($('#lPend')) $('#lPend').onclick = e => { e.preventDefault(); telaSync(); };
  $$('[data-abre]').forEach(b => b.onclick = () => escolher(b.dataset.abre));
  $$('#view [data-v]').forEach(b => b.onclick = () => abrirVisita(S.registros.find(r => r.id === b.dataset.v)));
  $$('#view [data-cf]').forEach(b => b.onclick = () => confirmarVisita(S.registros.find(r => r.id === b.dataset.cf)));
  $$('tr[data-emp]').forEach(tr => tr.onclick = async () => { await escolher(tr.dataset.emp, true); tr.dataset.go === 'val' ? validades() : plano(); });
  $('#mSenha').onclick = trocarSenha; $('#mSync').onclick = telaSync; $('#mSair').onclick = sair;
  window.scrollTo(0, 0);
}
function administracao() {
  if (!isAdm()) return mural();
  VIEW = administracao;
  $('#view').innerHTML = topo('Administração') + `<div class="tiles">
   <button class="tile adm" data-a="usr"><div class="ic">👤</div><div><b>Usuários e perfis</b><span>Acessos, aprovações e senhas</span></div>${pendUsr() ? `<i class="badge">${pendUsr()}</i>` : ''}</button>
   <button class="tile adm" data-a="docs"><div class="ic">📅</div><div><b>Documentos e prazos</b><span>Lista do controle de validades</span></div></button>
   <button class="tile adm" data-a="cfg"><div class="ic">⚙</div><div><b>Configurações do RIO</b><span>Documento de referência e revisão</span></div></button>
   <button class="tile adm" data-a="imp"><div class="ic">🏢</div><div><b>Importar empresas</b><span>Planilha de cadastro (.xlsx)</span></div></button></div>`;
  ligaVolta(mural);
  const A = { usr: abrirUsuarios, docs: docsConfig, cfg: cfgRio, imp: telaImportar };
  $$('[data-a]').forEach(b => b.onclick = () => A[b.dataset.a]());
}

/* ===================== SINCRONIZAÇÃO (tela) ===================== */
async function telaSync() {
  VIEW = telaSync;
  const confl = (await kv.get('conflitos')) || [];
  const fila = S.fila, nEmp = S.empresas.length, nReg = S.registros.length;
  $('#view').innerHTML = topo('Sincronização') + `
   <div class="cards"><div class="card"><b>${fila.length}</b><span>A enviar</span></div><div class="card"><b>${nReg}</b><span>Registros no aparelho</span></div><div class="card"><b>${nEmp}</b><span>Empresas no aparelho</span></div></div>
   <p>${navigator.onLine ? '🟢 Conectado' : '🔴 Sem internet'} · Última sincronização: <b>${S.sync.ultima ? new Date(S.sync.ultima).toLocaleString('pt-BR') : 'nunca'}</b></p>
   ${S.sync.erro ? `<div class="erro">Último erro: ${esc(S.sync.erro)}</div>` : ''}
   <div class="toolbar"><button class="pri" id="bS">🔄 Sincronizar agora</button></div>
   ${fila.length ? `<div class="grp">Aguardando envio</div><table class="list"><tbody>${fila.map(f => {
      const r = f.tipo === 'registro' ? f.obj : S.registros.find(x => x.id === (f.tipo === 'midia' ? f.registro : f.id));
      return `<tr><td>${esc(f.tipo === 'midia' ? (f.mime === 'image/png' ? 'Assinatura' : 'Foto') : f.tipo === 'excluir' ? 'Exclusão' : (MODS.find(m => m.id === (r || {}).modulo) || {}).nome || f.tipo)}<br><span class="hint">${esc(nomeEmp(empresa((r || {}).empresa)))} · ${new Date(f.quando).toLocaleString('pt-BR')}</span></td>
       <td>${esc(tituloReg(r))}${f.erro ? `<div class="late">${esc(f.erro)}</div>` : ''}</td><td>${f.erro ? `<button class="sm" data-re="${f.opId}">Tentar de novo</button> <button class="sm dan" data-dc="${f.opId}">Descartar</button>` : '⏳'}</td></tr>`; }).join('')}</tbody></table>` : ''}
   ${confl.length ? `<div class="grp">Conflitos de edição</div><p class="hint">Estes registros foram alterados por outra pessoa enquanto você editava. Ficou valendo a versão do servidor; sua versão está abaixo para você conferir e refazer o que for preciso.</p>
    <table class="list"><tbody>${confl.slice().reverse().map((c, i) => `<tr><td>${new Date(c.quando).toLocaleString('pt-BR')}<br><span class="hint">${esc(nomeEmp(empresa(c.empresa)))}</span></td><td><b>${esc(c.titulo)}</b><br><span class="hint">Alterado no servidor por ${esc(c.servidor.atualizadoPor)}</span><details><summary>Minha versão</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(c.meu, null, 1))}</pre></details></td></tr>`).join('')}</tbody></table>
    <div class="toolbar" style="margin-top:8px"><button id="bLc">Limpar lista de conflitos</button></div>` : ''}
   <div class="grp">Aparelho</div>
   <div class="toolbar"><button id="bInst" ${window.__instalar ? '' : 'hidden'}>📲 Instalar o app neste aparelho</button><button class="dan" id="bZera">Apagar dados deste aparelho</button></div>
   <p class="hint">Versão do app: ${VERSAO_APP}</p>`;
  ligaVolta(mural);
  $('#bS').onclick = async () => { await sincronizar(true); if (S.sync.erro) toast(S.sync.erro, 5000); else if (navigator.onLine) toast('Sincronizado ✔'); telaSync(); };
  $$('[data-re]').forEach(b => b.onclick = async () => { const f = S.fila.find(x => x.opId === +b.dataset.re); delete f.erro; await DB.put('fila', f); await carregarMemoria(); sincronizar(true); });
  $$('[data-dc]').forEach(b => b.onclick = async () => {
    if (!(await confirma('Descartar esta alteração? Ela não será enviada ao servidor.', 'Descartar'))) return;
    const f = S.fila.find(x => x.opId === +b.dataset.dc);
    if (f && f.tipo === 'registro') { const loc = S.registros.find(x => x.id === f.obj.id); if (loc && !loc.atualizado) await DB.del('registros', loc.id); }
    await DB.del('fila', +b.dataset.dc); await kv.set('desde', ''); await carregarMemoria(); toast('Descartada. Baixando de novo a versão do servidor…'); sincronizar(true);
  });
  if ($('#bLc')) $('#bLc').onclick = async () => { await kv.set('conflitos', []); telaSync(); };
  $('#bInst').onclick = () => window.__instalar && window.__instalar.prompt();
  $('#bZera').onclick = async () => {
    if (S.fila.length) return toast('Há alterações não enviadas. Sincronize antes de apagar os dados do aparelho.', 5000);
    if (!(await confirma('Apagar todos os dados guardados neste aparelho? Nada é apagado do servidor; tudo será baixado de novo no próximo login.', 'Apagar'))) return;
    for (const s of ['empresas', 'registros', 'usuarios', 'fila', 'midias']) await DB.limpar(s);
    for (const k of ['desde', 'token', 'empresa', 'recentes', 'conflitos']) await kv.set(k, '');
    location.reload();
  };
}

/* ===================== MINHA SENHA ===================== */
function trocarSenha() {
  if (!navigator.onLine) return toast('Para trocar a senha é preciso estar conectado.');
  dialogo(`<h3 style="margin-top:0">Trocar minha senha</h3>
   <div class="f" style="margin-bottom:10px"><label>Senha atual</label><input type="password" id="pA"></div>
   <div class="f" style="margin-bottom:10px"><label>Nova senha (mínimo 6 caracteres)</label><input type="password" id="pN"></div>
   <div class="f"><label>Repita a nova senha</label><input type="password" id="pR"></div>
   <div class="dlgbar"><button id="pC">Cancelar</button><button class="pri" id="pS">Salvar</button></div>`, fim => {
    $('#pC').onclick = () => fim();
    $('#pS').onclick = async () => {
      if ($('#pN').value !== $('#pR').value) return toast('As senhas não conferem.');
      try { await call('Salvando…', 'trocarSenha', S.token, $('#pA').value, $('#pN').value); } catch (e) { return; }
      fim(); toast('Senha alterada ✔');
    };
  });
}

/* ===================== ADMINISTRAÇÃO: USUÁRIOS ===================== */
const PERFIS = ['Administrador', 'Técnico', 'Secretária'];
const abrirUsuarios = () => { usuarios(); sincronizar(); };   // abre e já busca pedidos novos
const pendUsr = () => S.usuarios.filter(u => u.ativo === 'Pendente').length;
function usuarios(u) {
  if (!isAdm()) return mural();
  VIEW = () => usuarios(); u = u || {};
  const lista = S.usuarios.filter(x => x.ativo !== 'Pendente' && x.ativo !== 'Recusado').sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const pend = S.usuarios.filter(x => x.ativo === 'Pendente');
  $('#view').innerHTML = topo('Usuários e perfis') + `
   ${navigator.onLine ? '' : '<div class="aviso">Sem internet: o cadastro de usuários só funciona conectado.</div>'}
   ${pend.length ? `<div class="sec"><h2>Aguardando aprovação</h2><div style="padding:6px 14px">${pend.map(x => `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid #e6ecea">
     <div style="flex:1;min-width:180px"><b>${esc(x.nome)}</b><br><span class="hint">usuário: ${esc(x.login)}${x.email ? ' · ' + esc(x.email) : ''}</span></div>
     <select data-pf="${esc(x.id)}" style="width:auto">${PERFIS.map(p => `<option ${p === 'Técnico' ? 'selected' : ''}>${p}</option>`).join('')}</select>
     <button class="pri sm" data-ap="${esc(x.id)}">✔ Aprovar</button><button class="dan sm" data-rc="${esc(x.id)}">Recusar</button></div>`).join('')}</div></div>` : ''}
   <form id="fU"><div class="sec"><h2>${u.id ? 'Editar usuário' : 'Novo usuário'}</h2><div class="in">
    <div class="f c6"><label>Nome</label><input name="nome" required value="${esc(u.nome)}"></div>
    <div class="f c6"><label>Usuário (para entrar no portal)</label><input name="login" required autocapitalize="none" value="${esc(u.login)}" placeholder="Ex.: romel ou maria.silva"></div>
    <div class="f c12"><label>E-mail (opcional)</label><input name="email" type="email" value="${esc(u.email)}"></div>
    <div class="f c4"><label>Perfil</label><select name="perfil">${PERFIS.map(p => `<option ${(u.perfil || 'Técnico') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="f c4"><label>Ativo</label><select name="ativo">${(u.ativo === 'Pendente' ? ['Pendente', 'Sim', 'Não'] : ['Sim', 'Não']).map(p => `<option ${(u.ativo || 'Sim') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="f c4"><label>${u.id ? 'Nova senha (deixe em branco para manter)' : 'Senha provisória'}</label><input name="senha" type="text" autocomplete="off" ${u.id ? '' : 'required'}></div>
    <div class="c12" style="display:flex;gap:8px;justify-content:flex-end">${u.id ? '<button type="button" id="uN">Cancelar edição</button>' : ''}<button class="pri">Salvar</button></div>
   </div></div></form>
   <p class="hint"><b>Administrador</b>: tudo · <b>Técnico</b>: lança e consulta (edita só o que lançou) · <b>Secretária</b>: por enquanto igual ao técnico — vamos definindo.</p>
   <table class="list"><thead><tr><th>Nome</th><th>Usuário</th><th>Perfil</th><th>Ativo</th></tr></thead><tbody>
   ${lista.map(x => `<tr class="cl" data-id="${esc(x.id)}"><td><b>${esc(x.nome)}</b></td><td>${esc(x.login)}</td><td>${esc(x.perfil)}</td><td><span class="tag ${x.ativo === 'Sim' ? 's-ok' : 's-na'}">${esc(x.ativo)}</span></td></tr>`).join('')}
   </tbody></table>`;
  ligaVolta(administracao);
  if ($('#uN')) $('#uN').onclick = () => usuarios();
  $$('[data-ap]').forEach(b => b.onclick = async () => {
    const x = S.usuarios.find(y => y.id === b.dataset.ap), pf = $(`[data-pf="${b.dataset.ap}"]`).value;
    let r; try { r = await call('Aprovando…', 'salvarUsuario', S.token, { id: x.id, nome: x.nome, login: x.login, email: x.email, perfil: pf, ativo: 'Sim' }); } catch (e) { return; }
    await DB.put('usuarios', r); await carregarMemoria(); toast(`${x.nome} aprovado(a) como ${pf} ✔`); usuarios();
  });
  $$('[data-rc]').forEach(b => b.onclick = async () => {
    const x = S.usuarios.find(y => y.id === b.dataset.rc);
    if (!(await confirma(`Recusar o cadastro de ${x.nome}?`, 'Recusar'))) return;
    let r; try { r = await call('Recusando…', 'recusarUsuario', S.token, x.id); } catch (e) { return; }
    await DB.put('usuarios', r); await carregarMemoria(); toast('Cadastro recusado'); usuarios();
  });
  $$('tr[data-id]').forEach(tr => tr.onclick = () => usuarios(S.usuarios.find(x => x.id === tr.dataset.id)));
  $('#fU').onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target)); d.id = u.id || '';
    let r; try { r = await call('Salvando…', 'salvarUsuario', S.token, d); } catch (x) { return; }
    await DB.put('usuarios', r); await carregarMemoria(); toast('Usuário salvo ✔'); usuarios();
  };
  window.scrollTo(0, 0);
}

/* ===================== ADMINISTRAÇÃO: IMPORTAR EMPRESAS ===================== */
const MAPA_EMP = {
  'empresa': 'codigo', 'nome/razão social': 'razao', 'fantasia/apelido': 'fantasia', 'cnpj': 'cnpj', 'cpf': 'cpf', 'cnae': 'cnae',
  'atividade principal': 'atividade', 'grau de risco': 'grau', 'fone-comercial': 'fone', 'fone-celular': 'celular', 'email': 'email', 'cep': 'cep',
  'logradouro': 'logradouro', 'número': 'numero', 'bairro': 'bairro', 'cidade': 'cidade', 'estado': 'uf', 'empresa matriz': 'matriz', 'situação': 'situacao'
};
function carregaXlsx() {
  return window.XLSX ? Promise.resolve() : new Promise((ok, no) => {
    const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = ok; s.onerror = () => no(Error('Não foi possível carregar o leitor de planilhas. Verifique a internet.')); document.head.appendChild(s);
  });
}
function telaImportar() {
  if (!isAdm()) return mural();
  VIEW = null;
  $('#view').innerHTML = topo('Importar empresas') + `
   <div class="sec"><h2>Planilha de cadastro</h2><div style="padding:14px">
    <p>Escolha a planilha <b>EMPRESAS.xlsx</b> (aba "Dados"). Empresas que já existem são atualizadas pelo código da coluna <b>Empresa</b>; as novas são incluídas. Nada é apagado.</p>
    <input type="file" id="fx" accept=".xlsx,.xls,.csv">
    <div id="prev" style="margin-top:12px"></div>
   </div></div>`;
  ligaVolta(mural);
  $('#fx').onchange = async e => {
    const arq = e.target.files[0]; if (!arq) return;
    busy(true, 'Lendo planilha…');
    let linhas;
    try {
      await carregaXlsx();
      const wb = XLSX.read(await arq.arrayBuffer(), { type: 'array' });
      const ws = wb.Sheets['Dados'] || wb.Sheets[wb.SheetNames[0]];
      const bruto = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
      linhas = bruto.map(l => {
        const o = {};
        Object.keys(l).forEach(k => { const c = MAPA_EMP[norm(k).trim()] || MAPA_EMP[k.trim().toLowerCase()]; if (c) o[c] = String(l[k]).trim(); });
        if (o.email) o.email = o.email.replace(/\((geral|[^)]*)\)/gi, '').trim();
        if (o.situacao) o.ativo = /inativ|baixad/i.test(o.situacao) ? 'Não' : 'Sim';
        return o;
      }).filter(o => o.codigo && (o.razao || o.fantasia));
    } catch (x) { toast(x.message, 5000); return; } finally { busy(false); }
    if (!linhas.length) return $('#prev').innerHTML = '<div class="erro">Nenhuma empresa encontrada. Confira se a planilha tem as colunas "Empresa" e "Nome/Razão Social".</div>';
    $('#prev').innerHTML = `<p><b>${linhas.length}</b> empresas encontradas. Exemplos:</p><ul>${linhas.slice(0, 5).map(l => `<li>${esc(l.codigo)} – ${esc(l.fantasia || l.razao)} (${esc(l.cnpj || l.cpf)})</li>`).join('')}</ul>
     <button class="pri" id="bEnv">Importar ${linhas.length} empresas</button>`;
    $('#bEnv').onclick = async () => {
      if (!navigator.onLine) return toast('A importação precisa de internet.');
      let novas = 0, alt = 0;
      try {
        for (let i = 0; i < linhas.length; i += 200) {
          const r = await call(`Importando ${Math.min(i + 200, linhas.length)} de ${linhas.length}…`, 'importarEmpresas', S.token, linhas.slice(i, i + 200));
          novas += r.novas; alt += r.atualizadas;
        }
      } catch (x) { return; }
      busy(true, 'Atualizando o aparelho…'); await sincronizar(); busy(false);
      toast(`Importação concluída: ${novas} novas, ${alt} atualizadas ✔`, 5000);
      mural();
    };
  };
}

/* ===================== INÍCIO DO APP ===================== */
async function iniciar() {
  $('#versao').textContent = 'v' + VERSAO_APP;
  await DB.abrir();
  S.api = window.ROMSEG_API || (await kv.get('api')) || '';
  S.token = (await kv.get('token')) || '';
  S.user = (await kv.get('user')) || null;
  S.empresaId = (await kv.get('empresa')) || '';
  S.sync.ultima = (await kv.get('ultimaSync')) || '';
  S.cfg = (await kv.get('cfg')) || {};
  await carregarMemoria(); status();
  $('#bHome').onclick = () => S.token ? sairTela(mural) : null;
  $('#bSync').onclick = () => S.token ? sairTela(telaSync) : null;
  window.addEventListener('online', () => { status(); sincronizar(); });
  window.addEventListener('offline', status);
  window.addEventListener('beforeunload', e => { if (SUJO) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sincronizar(); });
  setInterval(() => sincronizar(), 120000);
  if (!S.api) return telaServidor();
  if (!S.token || !S.user) return telaLogin();
  mural();            // abre no mural com os dados do aparelho, mesmo sem internet
  sincronizar();
}

/* app instalável e atualização de versão */
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); window.__instalar = e; });
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // a cópia offline se atualiza sozinha; quando a versão nova assume, a tela recarrega (se não houver formulário aberto)
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden && navigator.onLine) reg.update().catch(() => { }); });
  }).catch(() => { });
  let recarregou = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (recarregou) return; recarregou = true;
    if (!SUJO) location.reload(); else toast('Nova versão do portal disponível. Salve o formulário e recarregue a página.', 8000);
  });
}

iniciar().catch(e => { $('#view').innerHTML = `<div class="erro">Erro ao iniciar: ${esc(e.message)}</div>`; });
})();
