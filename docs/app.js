/* PORTAL ROMSEG – Gestão Integrada de SST
   App que funciona offline: tudo é gravado primeiro no aparelho (IndexedDB)
   e enviado ao servidor (Apps Script → planilha no Drive) assim que há internet. */
(function () {
'use strict';
const VERSAO_APP = '0.1.1';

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
      const r = indexedDB.open('portal-romseg', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('kv', { keyPath: 'k' });
        d.createObjectStore('empresas', { keyPath: 'id' });
        d.createObjectStore('registros', { keyPath: 'id' });
        d.createObjectStore('usuarios', { keyPath: 'id' });
        d.createObjectStore('fila', { keyPath: 'opId', autoIncrement: true });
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
  api: '', token: '', user: null, empresaId: '',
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
async function salvarRegistro(modulo, id, data, dados) {
  const ex = S.registros.find(r => r.id === id);
  const rec = {
    id: id || uid(), empresa: ex ? ex.empresa : S.empresaId, modulo, data: data || hoje(), dados,
    criado: ex ? ex.criado : new Date().toISOString(), criadoPor: ex ? ex.criadoPor : S.user.login, criadoPorId: ex ? ex.criadoPorId : S.user.id,
    atualizado: ex ? ex.atualizado : '', atualizadoPor: S.user.login, excluido: false, _pendente: true
  };
  await DB.put('registros', rec);
  await enfileirar({ tipo: 'registro', obj: { id: rec.id, empresa: rec.empresa, modulo, data: rec.data, dados, base: ex && !ex._novo ? ex.atualizado : '' } });
  await carregarMemoria(); status();
  sincronizar();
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
      const lote = fila.slice(0, 100);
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
      const pend = new Set((await DB.all('fila')).map(f => f.tipo === 'registro' ? f.obj.id : f.id));
      if (res.empresas.length) { await DB.putMany('empresas', res.empresas); mudou = true; }
      const regs = res.registros.filter(r => !pend.has(r.id));
      if (regs.length) { await DB.putMany('registros', regs); mudou = true; }
      if (res.usuarios.length) { await DB.putMany('usuarios', res.usuarios); mudou = true; }
      S.user = res.usuario; await kv.set('user', S.user);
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
    S.empresaId && empresa(S.empresaId) ? home() : telaEmpresas();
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
   <div class="toolbar" style="margin-top:20px">${S.empresaId && empresa(S.empresaId) ? '<button id="bVolta">← Voltar</button>' : ''}<div class="sp"></div>${isAdm() ? `<button id="bUsr">👤 Usuários${pendUsr() ? ` <b style="color:var(--red)">(${pendUsr()} aguardando)</b>` : ''}</button>` : ''}<button id="bSair">Sair</button></div>`;
  const qi = $('#q');
  qi.oninput = () => { BUSCA = qi.value; const p = qi.selectionStart; telaEmpresas().then(() => { $('#q').focus(); $('#q').setSelectionRange(p, p); }); };
  $$('.emp').forEach(b => b.onclick = () => escolher(b.dataset.id));
  if ($('#bImp')) $('#bImp').onclick = telaImportar;
  if ($('#bVolta')) $('#bVolta').onclick = home;
  $('#bSair').onclick = sair;
  if ($('#bUsr')) $('#bUsr').onclick = abrirUsuarios;
}
async function escolher(id) {
  S.empresaId = id; BUSCA = '';
  await kv.set('empresa', id);
  const rec = ((await kv.get('recentes')) || []).filter(x => x !== id); rec.unshift(id);
  await kv.set('recentes', rec.slice(0, 8));
  home();
}

/* ===================== INÍCIO ===================== */
const MODS = [
  { id: 'rio', ic: '⚠', nome: 'Investigação de acidentes (RIO)', desc: 'Acidentes, incidentes e desvios críticos' },
  { id: 'cipa', ic: '👥', nome: 'Processo da CIPA', desc: 'Eleição, gestão, reuniões e atas' },
  { id: 'auditoria', ic: '🔎', nome: 'Auditorias', desc: 'Requisitos, evidências e não conformidades' },
  { id: 'validade', ic: '📅', nome: 'Controle de validades', desc: 'PGR, PCMSO, laudos, certificados' },
  { id: 'plano', ic: '📌', nome: 'Plano de ação integrado', desc: 'Todas as ações da empresa', ok: true },
  { id: 'treinamento', ic: '🎓', nome: 'Treinamentos', desc: 'Turmas, participantes e vencimentos' }
];
const atrasada = a => a.status !== 'Concluída' && a.prazo && a.prazo < hoje();

function home() {
  if (!S.empresaId || !empresa(S.empresaId)) return telaEmpresas();
  VIEW = home; SUJO = false;
  const e = empresa(S.empresaId);
  $('#empTopo').textContent = nomeEmp(e);
  const acoes = regsEmp('plano').map(r => r.dados), abertas = acoes.filter(a => a.status !== 'Concluída'), atr = abertas.filter(atrasada).length;
  const conflitos = S.fila.filter(f => f.erro).length;
  $('#view').innerHTML = `
   <div class="ttl"><h2>${esc(nomeEmp(e))}</h2><button id="bTroca">⇄ Trocar empresa</button></div>
   <p class="hint" style="margin-top:-6px">${esc(e.razao || '')}${e.cnpj ? ' · CNPJ ' + esc(e.cnpj) : ''}${e.cnae ? ' · CNAE ' + esc(e.cnae) : ''}${e.grau ? ' · Grau de risco ' + esc(e.grau) : ''}</p>
   ${isAdm() && pendUsr() ? `<div class="aviso">👤 ${pendUsr()} cadastro(s) aguardando sua aprovação. <a href="#" id="lUsr">Ver</a></div>` : ''}
   ${conflitos ? `<div class="erro">⚠ ${conflitos} alteração(ões) não puderam ser enviadas. <a href="#" id="lPend">Ver detalhes</a></div>` : ''}
   <div class="cards">
    <div class="card ${abertas.length ? 'alert' : ''}"><b>${abertas.length}</b><span>Ações abertas</span></div>
    <div class="card ${atr ? 'alert' : ''}"><b>${atr}</b><span>Ações atrasadas</span></div>
   </div>
   <div class="grp">Módulos</div>
   <div class="tiles">${MODS.map(m => `<button class="tile ${m.ok ? '' : 'off'}" data-m="${m.id}"><div class="ic">${m.ic}</div><div><b>${esc(m.nome)}</b><span>${m.ok ? esc(m.desc) : 'Em construção'}</span></div>${m.id === 'plano' && atr ? `<i class="badge">${atr}</i>` : ''}</button>`).join('')}</div>
   ${isAdm() ? `<div class="grp">Administração</div><div class="tiles">
    <button class="tile adm" data-a="usr"><div class="ic">👤</div><div><b>Usuários e perfis</b><span>Acessos, perfis e senhas</span></div>${pendUsr() ? `<i class="badge" title="aguardando aprovação">${pendUsr()}</i>` : ''}</button>
    <button class="tile adm" data-a="imp"><div class="ic">🏢</div><div><b>Importar empresas</b><span>Planilha de cadastro (.xlsx)</span></div></button>
   </div>` : ''}
   <div class="grp">Minha conta</div><div class="tiles">
    <button class="tile" data-a="senha"><div class="ic">🔑</div><div><b>Trocar minha senha</b><span>${esc(S.user.login)} · ${esc(S.user.perfil)}</span></div></button>
    <button class="tile" data-a="sync"><div class="ic">🔄</div><div><b>Sincronização</b><span>Dados guardados no aparelho</span></div></button>
    <button class="tile" data-a="sair"><div class="ic">⎋</div><div><b>Sair</b></div></button>
   </div>`;
  $('#bTroca').onclick = telaEmpresas;
  if ($('#lUsr')) $('#lUsr').onclick = ev => { ev.preventDefault(); abrirUsuarios(); };
  if ($('#lPend')) $('#lPend').onclick = ev => { ev.preventDefault(); telaSync(); };
  $$('[data-m]').forEach(b => b.onclick = () => b.dataset.m === 'plano' ? plano() : toast('Este módulo ainda está em construção.'));
  const A = { usr: abrirUsuarios, imp: telaImportar, senha: trocarSenha, sync: telaSync, sair: sair };
  $$('[data-a]').forEach(b => b.onclick = () => A[b.dataset.a]());
  window.scrollTo(0, 0);
}
function topo(t) { return `<div class="ttl"><button id="bVolta">← Início</button><h2>${esc(t)}</h2></div>`; }
async function sairTela(fn) { if (SUJO && !(await confirma('Há alterações não salvas. Sair mesmo assim?', 'Sair'))) return; SUJO = false; fn(); }
function ligaVolta(fn) { const b = $('#bVolta'); if (b) b.onclick = () => sairTela(fn || home); }
function tituloReg(r) { if (!r) return ''; const d = r.dados || {}; return d.acao || d.titulo || d.descricao || r.modulo; }

/* ===================== PLANO DE AÇÃO INTEGRADO ===================== */
const ST_PLANO = ['Aberta', 'Em andamento', 'Concluída'];
let PF = 'abertas', PQ = '';
function plano() {
  VIEW = plano; SUJO = false;
  const q = norm(PQ);
  const todas = regsEmp('plano');
  const lista = todas.filter(r => {
    const a = r.dados;
    return (PF === 'todas' || (PF === 'atrasadas' ? atrasada(a) : PF === 'concluidas' ? a.status === 'Concluída' : a.status !== 'Concluída'))
      && (!q || norm([a.acao, a.origem, a.responsavel, a.obs].join(' ')).includes(q));
  }).sort((x, y) => (x.dados.prazo || '9').localeCompare(y.dados.prazo || '9'));
  const tag = a => a.status === 'Concluída' ? 's-ok' : atrasada(a) ? 's-nc' : a.status === 'Em andamento' ? 's-pe' : 's-ab';
  $('#view').innerHTML = topo('Plano de ação integrado') + `
   <div class="toolbar">
    <select id="fP">${[['abertas', 'Abertas'], ['atrasadas', 'Atrasadas'], ['concluidas', 'Concluídas'], ['todas', 'Todas']].map(([v, l]) => `<option value="${v}" ${PF === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input id="q" placeholder="Buscar ação, origem, responsável…" value="${esc(PQ)}">
    ${perm().lancar ? '<button class="pri" id="bNova">+ Nova ação</button>' : ''}
   </div>
   ${lista.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Ação</th><th class="hide-m">Origem</th><th class="hide-m">Responsável</th><th>Prazo</th><th>Situação</th></tr></thead><tbody>
    ${lista.map(r => { const a = r.dados; return `<tr class="cl" data-id="${esc(r.id)}"><td>${esc(a.acao)}${r._pendente ? ' <span class="tag s-na" title="Ainda não enviada ao servidor">⏳</span>' : ''}</td><td class="hide-m">${esc(a.origem) || '—'}</td><td class="hide-m">${esc(a.responsavel) || '—'}</td>
     <td class="${atrasada(a) ? 'late' : ''}" style="white-space:nowrap">${fmtD(a.prazo) || '—'}</td><td><span class="tag ${tag(a)}">${atrasada(a) ? 'Atrasada' : esc(a.status)}</span></td></tr>`; }).join('')}
   </tbody></table></div>` : `<div class="empty">${todas.length ? 'Nenhuma ação neste filtro.' : 'Nenhuma ação cadastrada para esta empresa.'}</div>`}`;
  ligaVolta();
  $('#fP').onchange = e => { PF = e.target.value; plano(); };
  $('#q').oninput = e => { PQ = e.target.value; const p = e.target.selectionStart; plano(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  if ($('#bNova')) $('#bNova').onclick = () => planoForm();
  $$('tr[data-id]').forEach(tr => tr.onclick = () => planoForm(S.registros.find(r => r.id === tr.dataset.id)));
  window.scrollTo(0, 0);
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
      const r = f.tipo === 'registro' ? f.obj : S.registros.find(x => x.id === f.id);
      return `<tr><td>${esc(f.tipo === 'excluir' ? 'Exclusão' : (MODS.find(m => m.id === (r || {}).modulo) || {}).nome || f.tipo)}<br><span class="hint">${esc(nomeEmp(empresa((r || {}).empresa)))} · ${new Date(f.quando).toLocaleString('pt-BR')}</span></td>
       <td>${esc(tituloReg(r))}${f.erro ? `<div class="late">${esc(f.erro)}</div>` : ''}</td><td>${f.erro ? `<button class="sm" data-re="${f.opId}">Tentar de novo</button> <button class="sm dan" data-dc="${f.opId}">Descartar</button>` : '⏳'}</td></tr>`; }).join('')}</tbody></table>` : ''}
   ${confl.length ? `<div class="grp">Conflitos de edição</div><p class="hint">Estes registros foram alterados por outra pessoa enquanto você editava. Ficou valendo a versão do servidor; sua versão está abaixo para você conferir e refazer o que for preciso.</p>
    <table class="list"><tbody>${confl.slice().reverse().map((c, i) => `<tr><td>${new Date(c.quando).toLocaleString('pt-BR')}<br><span class="hint">${esc(nomeEmp(empresa(c.empresa)))}</span></td><td><b>${esc(c.titulo)}</b><br><span class="hint">Alterado no servidor por ${esc(c.servidor.atualizadoPor)}</span><details><summary>Minha versão</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(c.meu, null, 1))}</pre></details></td></tr>`).join('')}</tbody></table>
    <div class="toolbar" style="margin-top:8px"><button id="bLc">Limpar lista de conflitos</button></div>` : ''}
   <div class="grp">Aparelho</div>
   <div class="toolbar"><button id="bInst" ${window.__instalar ? '' : 'hidden'}>📲 Instalar o app neste aparelho</button><button class="dan" id="bZera">Apagar dados deste aparelho</button></div>
   <p class="hint">Versão do app: ${VERSAO_APP}</p>`;
  ligaVolta();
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
    for (const s of ['empresas', 'registros', 'usuarios', 'fila']) await DB.limpar(s);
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
  if (!isAdm()) return home();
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
  ligaVolta();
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
  if (!isAdm()) return home();
  VIEW = null;
  $('#view').innerHTML = topo('Importar empresas') + `
   <div class="sec"><h2>Planilha de cadastro</h2><div style="padding:14px">
    <p>Escolha a planilha <b>EMPRESAS.xlsx</b> (aba "Dados"). Empresas que já existem são atualizadas pelo código da coluna <b>Empresa</b>; as novas são incluídas. Nada é apagado.</p>
    <input type="file" id="fx" accept=".xlsx,.xls,.csv">
    <div id="prev" style="margin-top:12px"></div>
   </div></div>`;
  ligaVolta(() => S.empresaId ? home() : telaEmpresas());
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
      S.empresaId ? home() : telaEmpresas();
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
  await carregarMemoria(); status();
  $('#bHome').onclick = () => S.token ? sairTela(home) : null;
  $('#bSync').onclick = () => S.token ? sairTela(telaSync) : null;
  window.addEventListener('online', () => { status(); sincronizar(); });
  window.addEventListener('offline', status);
  window.addEventListener('beforeunload', e => { if (SUJO) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sincronizar(); });
  setInterval(() => sincronizar(), 120000);
  if (!S.api) return telaServidor();
  if (!S.token || !S.user) return telaLogin();
  home();             // abre com os dados do aparelho, mesmo sem internet
  sincronizar();
}

/* app instalável e atualização de versão */
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); window.__instalar = e; });
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          dialogo(`<h3 style="margin-top:0">Nova versão do portal</h3><p>Há uma atualização disponível. Os dados não enviados são preservados.</p><div class="dlgbar"><button id="aN">Depois</button><button class="pri" id="aS">Atualizar agora</button></div>`,
            fim => { $('#aN').onclick = () => fim(); $('#aS').onclick = () => { if (SUJO) return toast('Salve o formulário antes de atualizar.'); nw.postMessage('atualizar'); fim(); }; });
        }
      });
    });
  }).catch(() => { });
  let recarregou = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!recarregou) { recarregou = true; location.reload(); } });
}

iniciar().catch(e => { $('#view').innerHTML = `<div class="erro">Erro ao iniciar: ${esc(e.message)}</div>`; });
})();
