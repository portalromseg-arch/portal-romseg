/* PORTAL ROMSEG – Gestão Integrada de SST
   App que funciona offline: tudo é gravado primeiro no aparelho (IndexedDB)
   e enviado ao servidor (Apps Script → planilha no Drive) assim que há internet. */
(function () {
'use strict';
const VERSAO_APP = '0.23.20';
const VERSAO_SERVIDOR = 44;   // versão do Codigo.gs que este app espera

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
const ehCliente = () => !!S.user && S.user.perfil === 'Cliente';   // pessoa da empresa atendida: só vê os dados mensais dela
const perm = () => (S.user && S.user.perm) || {};
const ehTec = () => perm().agenda === 'atribuidas';   // técnica: vê e confirma a semana no mural; pedidos e treinamentos ficam dentro da empresa
const veGestao = () => perm().agenda === true || perm().agenda === 'ver';   // administrador monta o cronograma; secretária só consulta
const regsEmp = mod => S.registros.filter(r => r.empresa === S.empresaId && r.modulo === mod && !r.excluido);
/* auditoria de segurança: o administrador exclui todas; os demais, só as que criaram */
const podeExcAud = r => perm().excluir || (S.versaoServ >= 44 && !!r && !!S.user && !!r.criadoPorId && r.criadoPorId === S.user.id);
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
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), /^(anexar|baixar)/.test(fn) ? 240000 : 60000);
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
/* Uma gravação local e o tratamento da resposta do servidor nunca se misturam:
   cada um espera o outro terminar. */
let vezLocal = Promise.resolve();
function umPorVez(fn) { const p = vezLocal.then(fn); vezLocal = p.catch(() => { }); return p; }
/* Compara dados sem depender da ordem dos campos. O número do RIO é dado pelo servidor e não conta. */
function mesmosDados(modulo, a, b) {
  const ord = v => Array.isArray(v) ? v.map(ord) : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { if (v[k] !== undefined) o[k] = ord(v[k]); return o; }, {}) : v;
  const t = d => { const c = Object.assign({}, d); if (modulo === 'rio') { delete c.num; delete c.ano; } return JSON.stringify(ord(c)); };
  return t(a) === t(b);
}
async function enfileirar(op) {
  if (op.tipo === 'registro') {
    const ant = (await DB.all('fila')).find(f => f.tipo === 'registro' && f.obj.id === op.obj.id && !f.erro);
    if (ant) { op.obj.base = ant.obj.base; ant.obj = op.obj; ant.rev = (ant.rev || 0) + 1; ant.quando = new Date().toISOString(); await DB.put('fila', ant); S.fila = await DB.all('fila'); return; }
  }
  op.quando = new Date().toISOString();
  await DB.add('fila', op);
  S.fila = await DB.all('fila');
}

/* Grava um registro de qualquer módulo: primeiro no aparelho, depois envia. */
/* ações dentro de RIO, auditoria e reunião da CIPA: guarda o dia em que cada uma foi concluída (feitaEm) */
const LISTA_ACOES = { rio: 'plano', auditoria: 'itens', comportamental: 'itens', extintor: 'itens', cipa: 'deliberacoes' };
function marcaFeitas(modulo, dados, antes) {
  const k = LISTA_ACOES[modulo]; if (!k || !dados || !Array.isArray(dados[k])) return;
  const ant = ((antes || {})[k] || []).slice();
  dados[k].forEach(p => {
    if (!p || !p.acao) return;
    const j = ant.findIndex(x => x && x.acao === p.acao), v = j < 0 ? null : ant.splice(j, 1)[0];
    if (p.status !== 'Concluída') delete p.feitaEm;
    else if (v && v.status === 'Concluída') { if (v.feitaEm) p.feitaEm = v.feitaEm; }   // já estava concluída: mantém a data
    else p.feitaEm = hoje();
  });
}
async function salvarRegistro(modulo, id, data, dados, emp, semEnviar) {
  const rec = await umPorVez(async () => {
  const ex = id ? await DB.get('registros', id) : null;
  marcaFeitas(modulo, dados, ex && ex.dados);
  const rec = {
    id: id || uid(), empresa: ex ? ex.empresa : (emp || S.empresaId), modulo, data: data || hoje(), dados,
    criado: ex ? ex.criado : new Date().toISOString(), criadoPor: ex ? ex.criadoPor : S.user.login, criadoPorId: ex ? ex.criadoPorId : S.user.id,
    atualizado: ex ? ex.atualizado : '', atualizadoPor: S.user.login, excluido: false, _pendente: true
  };
  await DB.put('registros', rec);
  await enfileirar({ tipo: 'registro', obj: { id: rec.id, empresa: rec.empresa, modulo, data: rec.data, dados, base: ex && !ex._novo ? ex.atualizado : '' } });
  return rec;
  });
  await carregarMemoria(); status();
  if (!semEnviar) sincronizar();
  return rec;
}
async function excluirRegistro(r) {
  r.excluido = true; r._pendente = true;
  await umPorVez(async () => {
    await DB.put('registros', r);
    await enfileirar({ tipo: 'excluir', id: r.id });
  });
  await carregarMemoria(); status(); sincronizar();
}

let syncTimer = null;
async function sincronizar(manual) {
  if (!S.token || !S.api) return;
  if (S.sync.rodando) { S.sync.denovo = true; return; }
  if (!navigator.onLine) { if (manual) toast('Sem internet. Os dados ficam guardados no aparelho e serão enviados quando conectar.', 5000); status(); return; }
  S.sync.rodando = true; S.sync.erro = ''; status();
  let mudou = false; const tk = S.token;
  try {
    for (let volta = 0; volta < 20; volta++) {
      const fila = (await DB.all('fila')).filter(f => !f.erro);
      // lote limitado por quantidade e por tamanho (fotos são grandes)
      const lote = []; let tam = 0;
      for (const f of fila) { const t = JSON.stringify(f).length; if (lote.length && (lote.length >= 100 || tam + t > 6000000)) break; lote.push(f); tam += t; }
      const desde = (await kv.get('desde')) || '';
      // guarda o que está sendo enviado: se a resposta se perder, dá para reconhecer depois que o servidor já tinha gravado
      await umPorVez(async () => {
        for (const f of lote.filter(f => f.tipo === 'registro')) {
          const at = await DB.get('fila', f.opId); if (!at) continue;
          at.enviados = (at.enviados || []).filter(x => !mesmosDados(f.obj.modulo, x, f.obj.dados)).concat([f.obj.dados]).slice(-5);
          f.enviados = at.enviados; await DB.put('fila', at);
        }
      });
      const res = await api('sincronizar', S.token, { desde, limpeza: (await kv.get('limpeza')) || '', ops: lote.map(f => { const c = Object.assign({}, f); delete c.enviados; return c; }) });
      if (S.token !== tk) return;   // saiu enquanto esperava a resposta: não grava nada no aparelho
      if (res.psi) { const antes = JSON.stringify(S.psi || {}); S.psi = res.psi; await kv.set('psi', res.psi); if (antes !== JSON.stringify(res.psi)) mudou = true; }   // respostas recebidas em cada questionário psicossocial
      if (res.backup) { const antes = JSON.stringify(S.backup || ''); S.backup = res.backup; if (antes !== JSON.stringify(S.backup) && [mural, administracao].includes(VIEW)) mudou = true; }   // redesenha a tela com a situação que veio agora do servidor
      if (res.limpar) { await umPorVez(() => limpaAparelho(res.limpar)); await carregarMemoria(); mudou = true; continue; }
      await umPorVez(async () => {
      for (const r of res.resultados) {
        const f = lote.find(x => x.opId === r.opId);
        if (!f) continue;
        const at = f.tipo === 'registro' ? await DB.get('fila', f.opId) : null;
        const nova = at && (at.rev || 0) !== (f.rev || 0);   // a pessoa salvou de novo enquanto este envio estava em andamento
        const meuNoServidor = r.ok && r.conflito && !r.servidor.excluido && (f.enviados || []).some(d => mesmosDados(f.obj.modulo, d, r.servidor.dados));
        if ((nova && r.ok && !r.conflito && r.obj) || (meuNoServidor && (nova || !mesmosDados(f.obj.modulo, f.obj.dados, r.servidor.dados)))) {
          // o servidor tem uma versão anterior deste mesmo aparelho: a mais nova continua na fila, agora partindo dela
          const sv = r.obj || r.servidor, loc = await DB.get('registros', f.obj.id);
          at.obj.base = sv.atualizado; at.enviados = []; await DB.put('fila', at);
          if (loc) await DB.put('registros', Object.assign(loc, { atualizado: sv.atualizado, criado: sv.criado, criadoPor: sv.criadoPor, criadoPorId: sv.criadoPorId }));
          S.sync.denovo = true;
        } else if (meuNoServidor) {
          await DB.put('registros', r.servidor); await DB.del('fila', f.opId);
        } else if (nova && !r.ok) {
          S.sync.denovo = true;   // a versão recusada já foi substituída: tenta a nova
        } else if (r.ok && r.conflito) {
          if (at) f.obj = at.obj;   // guarda no conflito a versão mais nova deste aparelho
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
      const pendEmp = new Set((await DB.all('fila')).filter(f => f.tipo === 'empresa').map(f => f.obj.id));
      const emps = res.empresas.filter(e => !pendEmp.has(e.id));
      if (emps.length) { await DB.putMany('empresas', emps); mudou = true; IDX_EMP = null; }
      const regs = res.registros.filter(r => !pend.has(r.id));
      if (regs.length) { await DB.putMany('registros', regs); mudou = true; }
      if (res.usuarios.length) { await DB.putMany('usuarios', res.usuarios); mudou = true; }
      const permAntes = S.user && JSON.stringify([S.user.perfil, S.user.perm]);
      S.user = res.usuario; await kv.set('user', S.user);
      if (!perm().pend) for (const x of await DB.all('registros')) if (x.modulo === 'pendencia' && !(perm().tar && x.dados.tarefa)) await DB.del('registros', x.id);
      if (!perm().tar) for (const x of await DB.all('registros')) if (['tarefa', 'pgrcampo', 'pgrcliente', 'pgrentrev'].includes(x.modulo)) await DB.del('registros', x.id);
      if (!perm().trei) for (const x of await DB.all('registros')) if (x.modulo === 'treinamento') await DB.del('registros', x.id);
      if (!perm().interno) for (const x of await DB.all('registros')) if (x.modulo === 'interno') await DB.del('registros', x.id);
      if (ehCliente()) { await limpaCliente(); await DB.putMany('usuarios', res.usuarios); }
      if (res.cfg) { S.cfg = res.cfg; await kv.set('cfg', S.cfg); }
      S.versaoServ = res.versao || 1;
      if (res.msg !== undefined && !(res.msg < (convD().desde || ''))) setTimeout(trocaMsg, 0);
      const servMudou = (await kv.get('versaoServ')) !== S.versaoServ; await kv.set('versaoServ', S.versaoServ);   // servidor novo pode mandar dados que o antigo não mandava
      await kv.set('desde', servMudou || permAntes && permAntes !== JSON.stringify([S.user.perfil, S.user.perm]) ? '' : res.agora);   // mudou o que a pessoa pode ver: baixa tudo de novo
      S.sync.ultima = new Date().toISOString(); await kv.set('ultimaSync', S.sync.ultima);
      });
      if (fila.length <= lote.length) break;
    }
  } catch (e) {
    S.sync.erro = e.message;
    if (/^SESSAO\|/.test(e.message)) { S.sync.erro = e.message.split('|')[1]; if (S.token === tk) sessaoExpirada(S.sync.erro); }
  } finally {
    S.sync.rodando = false;
    await carregarMemoria();
    status();
    if (mudou && !SUJO && VIEW) VIEW();
    if (!S.sync.erro && !rioNaoSalvo()) enviaRasc().catch(() => { });
    if (S.sync.denovo) { S.sync.denovo = false; setTimeout(sincronizar, 300); }
    if (convD().novas.some(m => m.anexo)) setTimeout(trocaMsg, 0);
  }
}
function status() {
  const n = S.fila.length, erros = S.fila.filter(f => f.erro).length;
  const cls = 'sync ' + (S.sync.rodando ? 'run' : !navigator.onLine ? 'off' : n ? 'pend' : 'on');
  const txt = S.sync.rodando ? 'Sincronizando…' : !navigator.onLine ? (n ? `Offline · ${n} a enviar` : 'Offline')
    : erros ? `${erros} com erro` : n ? `${n} a enviar` : 'Sincronizado';
  $$('[data-sync]').forEach(b => { b.className = cls; });
  $$('.syncTxt').forEach(t => { t.textContent = txt; });
}
/* Os lançamentos de teste foram apagados no servidor: apaga também a cópia deste aparelho.
   Ficam o cronograma, as empresas, os usuários e a assinatura; depois baixa tudo de novo. */
async function limpaAparelho(marca) {
  const ag = {};
  for (const x of await DB.all('registros')) if (x.modulo === 'agenda' || x.modulo === 'servico' || x.modulo === 'interno') ag[x.id] = 1; else await DB.del('registros', x.id);
  for (const f of await DB.all('fila')) if (!(f.tipo === 'empresa' || (f.tipo === 'registro' && (f.obj.modulo === 'agenda' || f.obj.modulo === 'servico' || f.obj.modulo === 'interno')) || (f.tipo === 'excluir' && ag[f.id]))) await DB.del('fila', f.opId);
  for (const m of await DB.all('midias')) if (m.chave !== (S.user || {}).assinatura) await DB.del('midias', m.chave);
  await kv.set('conflitos', []); await kv.set('desde', ''); await kv.set('limpeza', marca);
}
/* No aparelho do cliente não fica nada além da(s) empresa(s) dele, dos dados mensais e das auditorias comportamentais (com as fotos) */
async function limpaCliente() {
  const minhas = S.user.empresas || [];
  for (const x of await DB.all('registros')) if (!['indicador', 'comportamental', 'extintor', 'auditoria', 'funcionarios'].includes(x.modulo) || !minhas.includes(x.empresa)) await DB.del('registros', x.id);
  for (const x of await DB.all('empresas')) if (!minhas.includes(x.id)) await DB.del('empresas', x.id);
  const fica = new Set((await DB.all('registros')).flatMap(x => ['comportamental', 'extintor', 'auditoria'].includes(x.modulo) ? (x.dados.itens || []).map(y => y.foto).concat((x.dados.assin || {}).chave) : x.modulo === 'indicador' ? (x.dados.treinos || []).map(y => y.foto) : []).concat(S.user.assinatura));
  await DB.limpar('usuarios'); for (const m of await DB.all('midias')) if (!fica.has(m.chave)) await DB.del('midias', m.chave);
}
/* Menu fixo: lateral no computador, embaixo no celular. "qual" marca a área em que a pessoa está. */
let AREA = 'mural', DENTRO = false, MODAT = '';   // DENTRO: há uma empresa aberta; MODAT: módulo aberto, destacado no menu lateral
/* módulos da empresa que a pessoa pode abrir, e a tela de cada um */
const modsPode = () => MODS.filter(m => (m.id !== 'tarefa' || perm().tar) && (m.id !== 'treinamento' || perm().trei));
const abreMod = k => ({ plano, rio: () => { RQ = ''; rioLista(); }, validade: validades, inspecao: inspLista, cipa: cipaLista, auditoria: compLista, extintor: () => { XF = XQ = ''; extLista(); }, indicador: indLista, dds: ddsLista, tarefa: () => tarLista(S.empresaId), treinamento: () => trTela(S.empresaId) })[k]();
const MOD_CURTO = { rio: 'Acidentes (RIO)', inspecao: 'Inspeções', validade: 'Validades', plano: 'Plano de ação', dds: 'DDS/Campanha' };
function modAt(k) { if (ehCliente()) return; MODAT = k; DENTRO = true; menu('empresa'); }
const subMenu = () => { const e = AREA === 'empresa' && DENTRO && !ehCliente() && empresa(S.empresaId); if (!e) return '';
  return `<div class="subm" role="group" aria-label="Módulos de ${esc(nomeEmp(e))}"><button class="sme${MODAT ? '' : ' on'}" data-sub="" ${MODAT ? '' : 'aria-current="page"'}>${esc(nomeEmp(e))}</button>${modsPode().map(m => [m, MOD_CURTO[m.id] || m.nome]).sort((a, b) => a[1].localeCompare(b[1], 'pt-BR')).map(([m, n]) => `<button class="${m.id === MODAT ? 'on' : ''}" ${m.id === MODAT ? 'aria-current="page"' : ''} data-sub="${m.id}">${esc(n)}</button>`).join('')}</div>`; };
function menu(qual) {
  if (qual) AREA = qual;
  document.body.classList.remove('entrada');
  const itens = ehCliente() ? [['graf', 'Dados mensais', 1, ''], ['auditoria', 'Auditorias', 1, ''], ['extintor', 'Extintores', (S.user.empresas || []).some(extUsa), ''], ['mais', 'Mais', 1, '']].filter(x => x[2]) : [['mural', 'Mural', 1, ''], ['msg', 'Mensagens', 1, ''], ['empresa', 'Empresas', 1, 'dest'], ['cal', 'Cronograma', !ehTec(), ''],
    ['check', 'Processos', perm().tar, ehTec() ? '' : 'so-d'], ['cap', 'Treinamentos', perm().trei && !ehTec(), 'so-d'], ['escudo', 'Controle interno', perm().interno, 'so-d'], ['ajuste', 'Administração', isAdm(), 'so-d'], ['mais', 'Mais', 1, 'so-m']].filter(x => x[2]);
  const mob = ehCliente() ? AREA : AREA === 'ajuste' || AREA === 'escudo' || (AREA === 'check' && !ehTec()) || AREA === 'cap' ? 'mais' : AREA, pend = isAdm() ? pendUsr() : 0, nSol = isAdm() ? solAbertas().length : 0;
  $('#menuI').classList.toggle('dois', itens.length === 2); $('#menuI').style.setProperty('--n', itens.filter(x => !/so-d/.test(x[3])).length);
  $('#menuI').innerHTML = itens.map(([k, l, , c]) => `<button class="${c} ${k === AREA || (k === 'mais' && k === mob) ? 'on' : k === mob ? 'on-m' : ''}" ${k === AREA ? 'aria-current="page"' : ''} data-ir="${k}"><em class="i i-${k}"></em><span>${l}</span>${pend && (k === 'ajuste' || k === 'mais') ? `<span class="n">${pend}</span>` : ''}${nSol && k === 'cal' ? `<span class="n">${nSol}</span>` : ''}${k === 'msg' ? `<span class="n" id="nMsg" ${nNovas() ? '' : 'hidden'}>${nNovas()}</span>` : ''}</button>${k === 'empresa' ? subMenu() : ''}`).join('');
  $$('#menuI [data-sub]').forEach(b => b.onclick = () => sairTela(() => b.dataset.sub ? abreMod(b.dataset.sub) : home()));
  $('#topoNome').textContent = (S.user || {}).nome || '';
  $('#bQuem').innerHTML = `<b>${esc((S.user || {}).nome)}</b><span>${esc((S.user || {}).perfil)}</span>`;
  const ir = { msg: () => mensagens(''), mural: () => { MW = ''; mural(); }, empresa: telaEmpresas, cal: () => { CW = semanaV(); cronograma(); }, graf: indLista, auditoria: compLista, extintor: () => { XF = XQ = ''; extLista(); }, ajuste: administracao, escudo: interno, check: () => tarLista(''), cap: () => trTela(''), mais: telaMais };
  $$('[data-ir]').forEach(b => b.onclick = () => sairTela(ir[b.dataset.ir]));
}
function semMenu() { document.body.classList.add('entrada'); }
const MARCA = '<div class="marca"><img src="img/simbolo.png" alt=""><img src="img/nome.png" alt="Romseg"></div>';
const SETA = '<em class="i i-vai seta"></em>';
/* Conta da pessoa e, no celular, o que não cabe no menu de baixo */
function telaMais() {
  VIEW = telaMais; menu('mais'); $('#empTopo').textContent = 'Mais opções';
  const it = (k, ic, t, d) => `<button class="tile" data-k="${k}"><div class="ic"><em class="i i-${ic}"></em></div><div><b>${t}</b><span>${d}</span></div>${SETA}</button>`;
  $('#view').innerHTML = `<div class="cab"><div><small>${esc(S.user.perfil)}</small><h1>${esc(S.user.nome)}</h1></div></div><div class="tiles">
   ${perm().tar && !ehTec() ? it('tar', 'check', 'Processos', 'Etapas, prazos e responsáveis') : ''}${perm().trei && !ehTec() ? it('trei', 'cap', 'Treinamentos', 'Turmas, listas, certificados e validades') : ''}${perm().interno ? it('int', 'escudo', 'Controle interno Romseg', 'ASOs, equipamentos, contratos e treinamentos') : ''}${isAdm() ? it('adm', 'ajuste', 'Administração', 'Usuários, documentos e configurações') : ''}
   ${it('ass', 'lapis', 'Minha assinatura', S.user.assinatura ? 'Cadastrada: sai nos documentos que você assina' : 'Cadastre a imagem para sair nos documentos que você assina')}
   ${it('sync', 'sync', 'Sincronização', 'O que falta enviar e conflitos')}${it('senha', 'chave', 'Trocar senha', 'Altere a sua senha de acesso')}${it('sair', 'sair', 'Sair', 'Encerrar o acesso neste aparelho')}</div>`;
  const M = { tar: () => tarLista(''), trei: () => trTela(''), int: interno, ass: telaAssinatura, adm: administracao, sync: telaSync, senha: trocarSenha, sair };
  $$('[data-k]').forEach(b => b.onclick = () => M[b.dataset.k]());
  window.scrollTo(0, 0);
}
/* Apaga tudo o que o portal guardou neste aparelho. Só ficam o endereço do servidor e os votos de uma eleição da CIPA em curso. */
async function apagaAparelho() {
  S.token = ''; await esperarSync();
  await umPorVez(async () => {
    const fica = (await DB.all('kv')).filter(x => ['api', 'limpeza'].includes(x.k) || /^votos:/.test(x.k));
    for (const s of ['empresas', 'registros', 'usuarios', 'fila', 'midias', 'kv']) await DB.limpar(s);
    for (const x of fica) await DB.put('kv', x);
  });
  try { localStorage.removeItem('romseg_formvisto'); } catch (e) { }
  S.user = null; S.rasc = []; S.empresaId = ''; S.assSrc = ''; S.cfg = {}; S.vistoCli = null; S.backup = null; S.psi = null; S.conv = null; S.sync.ultima = ''; IDX_EMP = null; $('#print').innerHTML = ''; await carregarMemoria(); status();
}
/* urna da CIPA aberta neste aparelho: apagar agora perderia a eleição */
const temUrna = () => S.registros.some(r => { try { return r.modulo === 'cipa' && !r.excluido && !r.dados.resultado && localStorage.getItem('urna:' + r.id); } catch (e) { return false; } });
async function sessaoExpirada(msg) {
  const obriga = /desativado|encerrado/.test(msg || '');
  if (obriga || (!S.fila.length && !temUrna() && !temRasc())) { S.token = ''; setTimeout(async () => { await apagaAparelho(); toast(obriga ? msg + ' Os dados foram apagados deste aparelho.' : 'Sua sessão expirou. Entre novamente.', 7000); telaLogin(); }, 0); return; }
  S.token = ''; await kv.set('token', '');
  toast('Sua sessão expirou. Entre novamente; os dados não enviados continuam guardados.', 6000);
  telaLogin();
}

/* ===================== TELAS: CONFIGURAÇÃO E LOGIN ===================== */
function telaServidor() {
  VIEW = null; semMenu();
  $('#view').innerHTML = `<div class="box">${MARCA}<h2>Configurar servidor</h2>
   <p class="hint">Cole o endereço do App da Web do Apps Script (termina em <b>/exec</b>). Isso é feito uma vez só em cada aparelho.</p>
   <div class="f"><label>Endereço do servidor</label><input id="sUrl" value="${esc(S.api)}" placeholder="https://script.google.com/macros/s/…/exec"></div>
   <button class="pri" id="sOk" style="width:100%">Testar e salvar</button></div>`;
  $('#sOk').onclick = async () => {
    const u = $('#sUrl').value.trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) return toast('Endereço inválido. Ele deve começar com https://script.google.com/macros/s/ e terminar em /exec');
    const ant = S.api; S.api = u;
    try { await call('Testando…', 'ping'); } catch (e) { S.api = ant; return; }
    await kv.set('api', u); toast('Servidor configurado'); telaLogin();
  };
}

function telaLogin() {
  VIEW = null; semMenu(); $('#empTopo').textContent = 'Gestão Integrada de SST';
  $('#view').innerHTML = `<form class="box" id="fL">${MARCA}<div><h2>Entrar no portal</h2><p class="hint" style="font-size:15px;margin-top:4px">Gestão integrada de SST</p></div>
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
    // aparelho que troca entre equipe e cliente: apaga os dados de um antes de abrir para o outro
    const eraCli = ehCliente(), vaiCli = r.usuario.perfil === 'Cliente';
    if (eraCli !== vaiCli || (vaiCli && outro)) {
      if (S.fila.length) { api('sair', r.token).catch(() => { }); return toast('Neste aparelho há alterações de outra pessoa ainda não enviadas. Ela precisa entrar e sincronizar antes.', 7000); }
      for (const x of ['empresas', 'registros', 'usuarios', 'midias']) await DB.limpar(x);
      for (const k of ['desde', 'recentes', 'conflitos', 'empresa', 'cfg']) await kv.set(k, '');
      S.empresaId = ''; await carregarMemoria();
    }
    S.token = r.token; S.user = r.usuario; S.assSrc = '';
    await kv.set('token', S.token); await kv.set('user', S.user);
    if (outro) { await kv.set('empresa', ''); S.empresaId = ''; }
    busy(true, 'Baixando dados…'); await sincronizar(); busy(false);
    if (S.sync.erro) toast(S.sync.erro, 5000);
    carregaAssinatura(); mural(); if (r.fraca) trocarSenha(d.senha);
  };
}

function telaCadastro() {
  VIEW = null; semMenu();
  $('#view').innerHTML = `<form class="box" id="fC">${MARCA}<h2>Pedir acesso</h2>
   <p class="hint">Preencha seus dados. O administrador vai aprovar e definir o seu perfil; depois disso você já consegue entrar.</p>
   ${navigator.onLine ? '' : '<div class="aviso">Você está sem internet. O cadastro precisa de conexão.</div>'}
   <div class="f"><label>Nome completo</label><input name="nome" required autocomplete="name"></div>
   <div class="f"><label>Usuário (para entrar no portal)</label><input name="login" required autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Ex.: maria.silva"></div>
   <div class="f"><label>E-mail (opcional)</label><input name="email" type="email" autocomplete="email"></div>
   <div class="f"><label>Senha (8 ou mais, com letras e números)</label><input name="senha" type="password" required autocomplete="new-password"></div>
   <div class="f"><label>Repita a senha</label><input name="senha2" type="password" required autocomplete="new-password"></div>
   <button class="pri" style="width:100%">Enviar cadastro</button>
   <p style="text-align:center;margin:14px 0 0"><a href="#" id="lVolta"><em class="i i-volta"></em> Voltar para o login</a></p></form>`;
  $('#lVolta').onclick = e => { e.preventDefault(); telaLogin(); };
  $('#fC').onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    if (d.senha !== d.senha2) return toast('As senhas não conferem.');
    if (!senhaBoa(d.senha)) return toast('A senha precisa ter 8 ou mais caracteres, com letras e números.', 5000);
    delete d.senha2;
    let r; try { r = await call('Enviando…', 'cadastrar', d); } catch (x) { return; }
    $('#view').innerHTML = `<div class="box">${MARCA}<h2>Cadastro enviado</h2><p>Seu usuário é <b>${esc(r.login)}</b>.</p>
     <p>Assim que o administrador aprovar, você poderá entrar com ele e a senha que criou.</p><button class="pri" id="bOk" style="width:100%">Ir para o login</button></div>`;
    S.user = Object.assign({}, S.user || {}, { login: r.login });
    $('#bOk').onclick = telaLogin;
  };
}

async function sair() {
  if (S.fila.length && navigator.onLine) { busy(true, 'Enviando o que falta…'); try { await sincronizar(); await esperarSync(); } finally { busy(false); } if (!S.token) return; }
  if (convD().novas.length && navigator.onLine) { busy(true, 'Enviando mensagens…'); try { for (let i = 0; i < 20 && (msgRoda || convD().novas.length); i++) { if (!msgRoda) await trocaMsg(); await new Promise(z => setTimeout(z, 300)); } } finally { busy(false); } if (!S.token) return; }
  const n = S.fila.length + convD().novas.length, urna = temUrna(), rasc = temRasc();
  // com algo ainda não enviado, a cópia fica no aparelho para não perder trabalho; sem pendências, sai limpo
  if (n || urna || rasc) { if (!(await confirma(`${urna ? 'Há uma eleição da CIPA aberta neste aparelho.' : rasc && !n ? 'Há RIO em aberto (não salvo) neste aparelho.' : `Há ${n} alteração(ões) ainda não enviadas.`} Para não perder nada, os dados continuam guardados neste aparelho até o próximo login. Sair mesmo assim?`, 'Sair'))) return; }
  else if (!(await confirma(navigator.onLine ? 'Sair do portal? Os dados guardados neste aparelho serão apagados e baixados de novo no próximo acesso.' : 'Você está sem internet. Se sair, os dados deste aparelho são apagados e só dá para entrar de novo com conexão. Sair mesmo assim?', 'Sair'))) return;
  if (navigator.onLine) api('sair', S.token).catch(() => { });
  if (n || urna || rasc) { S.token = ''; await kv.set('token', ''); } else { busy(true, 'Saindo…'); try { await apagaAparelho(); } finally { busy(false); } }
  telaLogin();
}

/* ===================== ESCOLHA DA EMPRESA ===================== */
let BUSCA = '';
async function telaEmpresas() {
  if (S.token && ehCliente()) return indLista();
  VIEW = telaEmpresas; SUJO = false; DENTRO = false; menu('empresa');
  $('#empTopo').textContent = 'Escolha a empresa';
  const rec = ((await kv.get('recentes')) || []).map(empresa).filter(Boolean);
  const q = norm(BUSCA).trim(), qd = q.replace(/\D/g, '');
  const achados = q ? S.empresas.filter(e => norm([e.fantasia, e.razao, e.cidade, e.codigo].join(' ')).includes(q) || (qd.length >= 3 && String(e.cnpj || e.cpf || '').replace(/\D/g, '').includes(qd))) : [];
  const ocultas = isAdm() ? (await DB.all('empresas')).filter(e => e.ativo === 'Não') : [];
  const item = e => `<button class="emp" data-id="${esc(e.id)}"><b>${esc(nomeEmp(e))}</b><small>${esc(e.razao && e.razao !== e.fantasia ? e.razao + ' · ' : '')}${esc(e.cnpj || e.cpf || '')}${e.cidade ? ' · ' + esc(e.cidade) + '/' + esc(e.uf) : ''}</small></button>`;
  $('#view').innerHTML = `
   <div class="cab"><div><small>${S.empresas.length} empresas cadastradas</small><h1>Qual empresa você vai atender?</h1></div><div class="cbtns"><button id="bTds">Ver todas as empresas</button>${isAdm() ? '<button class="pri" id="bNova">+ Nova empresa</button>' : ''}</div></div>
   <div class="toolbar"><input id="q" placeholder="Buscar por nome, fantasia, CNPJ, cidade ou código…" value="${esc(BUSCA)}" autocomplete="off"></div>
   ${!S.empresas.length ? `<div class="empty">Nenhuma empresa no aparelho ainda.${isAdm() ? '<br><br><button class="pri" id="bImp">Importar planilha de empresas</button>' : '<br>Conecte-se à internet e aguarde a sincronização.'}</div>` :
     q ? (achados.length ? achados.slice(0, 60).map(item).join('') + (achados.length > 60 ? `<p class="hint">Mostrando 60 de ${achados.length}. Refine a busca.</p>` : '') : '<div class="empty">Nenhuma empresa encontrada.</div>')
       : (rec.length ? `<div class="grp">Usadas recentemente</div>${rec.map(item).join('')}` : '') + '<p class="hint">Digite para buscar em todas as empresas.</p>'}
   ${ocultas.length ? `<p class="hint"><a href="#" id="bOc">Empresas ocultas (${ocultas.length})</a></p>` : ''}`;
  const qi = $('#q');
  qi.oninput = () => { BUSCA = qi.value; const p = qi.selectionStart; telaEmpresas().then(() => { $('#q').focus(); $('#q').setSelectionRange(p, p); }); };
  $$('.emp').forEach(b => b.onclick = () => escolher(b.dataset.id));
  if ($('#bImp')) $('#bImp').onclick = telaImportar;
  $('#bTds').onclick = () => empresasTodas(); if ($('#bNova')) $('#bNova').onclick = () => empresaForm();
  if ($('#bOc')) $('#bOc').onclick = ev => { ev.preventDefault(); dialogo(`<h3 style="margin-top:0">Empresas ocultas</h3><p class="hint">Escolha a empresa para voltar a mostrar no portal.</p><div style="max-height:320px;overflow:auto">${ocultas.map(e => `<button class="emp" data-oc="${esc(e.id)}"><b>${esc(nomeEmp(e))}</b><small>${esc(e.cnpj || '')}</small></button>`).join('')}</div><div class="dlgbar"><button id="oF">Fechar</button></div>`, fim => {
    $('#oF').onclick = () => fim(); $$('[data-oc]').forEach(b => b.onclick = async () => { const e = ocultas.find(x => x.id === b.dataset.oc); fim(); await salvarEmpresa(Object.assign({}, e, { ativo: 'Sim' })); toast('Empresa visível de novo'); escolher(e.id); }); }); };
}
/* Todas as empresas numa tabela, com filtros. O administrador ajusta tipo e frequência ali mesmo, uma a uma ou em lote. */
let TE = { q: '', tipo: '', per: '', serv: '', n: 100 }, TEA = {}, TES = new Set();   // filtros, alterações ainda não salvas, marcadas
/* serviços já realizados em cada empresa, pelo que está lançado no portal */
function servicosEmp() {
  const m = {}, p = (id, s) => { if (id && id !== '*' && s) (m[id] = m[id] || new Set()).add(s); };
  agenda().forEach(r => { const d = r.dados; (d.status === 'Realizada' ? d.empresas || [] : d.status === 'Realizada em outra empresa' ? [d.empresaRealizada] : []).forEach(id => (d.realizadas || []).forEach(a => p(id, a))); });
  const DE = { 'PGR': 'Levantamento/atualização de PGR' };
  servicos().forEach(r => { const d = r.dados; if (stServ(d) === 'Realizado') p(d.empresa, d.servico === 'Outros' ? d.detalhe : DE[d.servico] || d.servico); });
  const N = { inspecao: 'Inspeção', auditoria: 'Olhar Seguro', comportamental: 'Auditoria comportamental', cipa: 'CIPA', rio: 'Investigação de acidente' };
  S.registros.forEach(r => { if (r.excluido) return; const d = r.dados;
    if (N[r.modulo]) { if (!doCliente(r)) p(r.empresa, N[r.modulo]); } else if (r.modulo === 'tarefa' && d.status === 'Concluída' && modTar(d)) p(r.empresa, d.tipo === 'pgr' ? 'Levantamento/atualização de PGR' : modTar(d).nome);
    else if (r.modulo === 'treinamento' && (d.k === 'hist' || (d.k === 'turma' && d.presOkEm && d.status !== 'Cancelada'))) p(r.empresa, 'Treinamento'); });
  return m;
}
function empresasTodas() {
  if (ehCliente()) return indLista();
  VIEW = empresasTodas; DENTRO = false; menu('empresa'); $('#empTopo').textContent = 'Todas as empresas';
  const adm = isAdm(), sv = servicosEmp(), q = norm(TE.q).trim(), nd = '—nd', atual = e => Object.assign({ tipoCliente: tipoCli(e), periodicidade: e.periodicidade || '' }, TEA[e.id]);
  const sug = S.empresas.filter(e => !e.tipoCliente && tipoCli(e) && !TEA[e.id]);
  const l = S.empresas.filter(e => { const a = { t: tipoCli(e), p: e.periodicidade || '' };   // filtra pelo que está salvo: a linha não some enquanto é ajustada
    return (!q || norm([e.fantasia, e.razao, e.cidade, e.codigo, e.cnpj].join(' ')).includes(q)) && (!TE.tipo || (TE.tipo === nd ? !a.t : a.t === TE.tipo)) && (!TE.per || (TE.per === nd ? !a.p : a.p === TE.per)) && (!TE.serv || (TE.serv === nd ? !sv[e.id] : sv[e.id] && sv[e.id].has(TE.serv))); })
    .sort((a, b) => nomeEmp(a).localeCompare(nomeEmp(b), 'pt-BR'));
  TES = new Set([...TES].filter(id => l.some(e => e.id === id)));
  const servs = [...new Set(Object.values(sv).flatMap(x => [...x]))].sort((a, b) => a.localeCompare(b, 'pt-BR')), nA = Object.keys(TEA).length; SUJO = nA > 0;
  const op = (v, t, s) => `<option value="${esc(v)}" ${s === v ? 'selected' : ''}>${esc(t)}</option>`, tipos = Object.keys(TIPOS_CLI);
  const lin = e => { const a = atual(e), alt = !!TEA[e.id], ps = a.tipoCliente ? TIPOS_CLI[a.tipoCliente] : PERIODOS;
    return `<tr class="${alt ? 'alt' : ''}">${adm ? `<td><input type="checkbox" data-ck="${esc(e.id)}" aria-label="Marcar ${esc(nomeEmp(e))}" ${TES.has(e.id) ? 'checked' : ''}></td>` : ''}<td><button class="lnk" data-ab="${esc(e.id)}"><b>${esc(nomeEmp(e))}</b></button><br><span class="hint">${esc([e.cnpj || e.cpf, e.cidade && e.cidade + (e.uf ? '/' + e.uf : '')].filter(Boolean).join(' · '))}${e.contrato === 'Suspenso' ? ' · contrato suspenso' : ''}</span></td>
     <td>${adm ? `<select data-tt="${esc(e.id)}" aria-label="Tipo de atendimento">${op('', '— não definido —', a.tipoCliente)}${tipos.map(t => op(t, t, a.tipoCliente)).join('')}</select>${!e.tipoCliente && !alt && a.tipoCliente ? '<small class="hint">sugerido</small>' : ''}` : esc(a.tipoCliente || '—')}</td>
     <td>${a.tipoCliente === 'Serviço pontual' ? '<span class="hint">não se aplica</span>' : adm ? `<select data-tp="${esc(e.id)}" aria-label="Frequência das visitas" ${a.tipoCliente && !a.periodicidade ? 'class="falta"' : ''}>${op('', '— escolha —', a.periodicidade)}${ps.concat(a.periodicidade && !ps.includes(a.periodicidade) ? [a.periodicidade] : []).map(p => op(p, p, a.periodicidade)).join('')}</select>` : esc(a.periodicidade || '—')}</td>
     <td>${sv[e.id] ? esc([...sv[e.id]].sort().join(', ')) : '<span class="hint">—</span>'}</td>${adm ? `<td><button class="sm" data-ed="${esc(e.id)}">Editar</button></td>` : ''}</tr>`; };
  $('#view').innerHTML = topo('Todas as empresas') + `
   <div class="toolbar"><input id="tQ" placeholder="Buscar por nome, CNPJ, cidade ou código…" value="${esc(TE.q)}" autocomplete="off">
    <select id="tT" aria-label="Filtrar por tipo">${op('', 'Todos os tipos', TE.tipo)}${tipos.map(t => op(t, t, TE.tipo)).join('')}${op(nd, 'Sem tipo definido', TE.tipo)}</select>
    <select id="tP" aria-label="Filtrar por frequência">${op('', 'Todas as frequências', TE.per)}${PERIODOS.map(t => op(t, t, TE.per)).join('')}${op(nd, 'Sem frequência', TE.per)}</select>
    <select id="tS" aria-label="Filtrar por serviço realizado">${op('', 'Todos os serviços realizados', TE.serv)}${servs.map(t => op(t, t, TE.serv)).join('')}${op(nd, 'Sem serviço lançado', TE.serv)}</select></div>
   ${adm && sug.length ? `<div class="aviso">${sug.length} empresa(s) têm um tipo <b>sugerido pela frequência</b> que já estava no cadastro. <button class="sm" id="tSg">Aceitar as sugestões</button></div>` : ''}
   ${adm ? `<div class="toolbar"><label class="hint" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="tTd" style="width:auto" ${l.length && TES.size === l.length ? 'checked' : ''}>Marcar as ${l.length} da lista</label>${TES.size ? `<b>${TES.size} marcada(s):</b><select id="lTp" aria-label="Tipo para as marcadas">${op('', 'Tipo…', '')}${tipos.map(t => op(t, t, '')).join('')}</select><select id="lPr" aria-label="Frequência para as marcadas" hidden></select><button id="lAp">Aplicar às marcadas</button>` : ''}</div>` : `<p class="hint">${l.length} empresa(s)</p>`}
   ${l.length ? `<div style="overflow:auto"><table class="list tds"><thead><tr>${adm ? '<th></th>' : ''}<th>Empresa</th><th>Tipo de atendimento</th><th>Frequência</th><th>Serviços realizados</th>${adm ? '<th></th>' : ''}</tr></thead><tbody>${l.slice(0, TE.n).map(lin).join('')}</tbody></table></div>${l.length > TE.n ? `<p class="hint">Mostrando ${TE.n} de ${l.length}. <a href="#" id="tMs">Mostrar mais</a></p>` : ''}` : '<div class="empty">Nenhuma empresa com esses filtros.</div>'}
   ${nA ? `<div class="formbar"><span class="hint">${nA} empresa(s) alterada(s)</span><button id="tX">Descartar</button><button class="pri" id="tOk">Salvar alterações</button></div>` : ''}`;
  const re = () => { const y = window.scrollY; empresasTodas(); window.scrollTo(0, y); };
  const muda = (id, n) => { const e = empresa(id), a = Object.assign(atual(e), n); if (a.tipoCliente === 'Serviço pontual') a.periodicidade = ''; else if (n.tipoCliente && !TIPOS_CLI[a.tipoCliente].includes(a.periodicidade)) a.periodicidade = '';
    if (a.tipoCliente === (e.tipoCliente || '') && a.periodicidade === (e.periodicidade || '')) delete TEA[id]; else TEA[id] = { tipoCliente: a.tipoCliente, periodicidade: a.periodicidade }; };
  const sair = fn => sairTela(() => { TEA = {}; TES.clear(); fn(); });
  $('#bVolta').onclick = () => sair(telaEmpresas);
  $('#tQ').oninput = ev => { TE.q = ev.target.value; TE.n = 100; const p = ev.target.selectionStart; empresasTodas(); $('#tQ').focus(); $('#tQ').setSelectionRange(p, p); };
  [['tT', 'tipo'], ['tP', 'per'], ['tS', 'serv']].forEach(([i, k]) => $('#' + i).onchange = ev => { TE[k] = ev.target.value; TE.n = 100; empresasTodas(); });
  if ($('#tMs')) $('#tMs').onclick = ev => { ev.preventDefault(); TE.n += 200; re(); };
  $$('[data-ab]').forEach(b => b.onclick = () => sair(() => escolher(b.dataset.ab)));
  if (!adm) return;
  $$('[data-ed]').forEach(b => b.onclick = () => { if (nA) return toast('Salve ou descarte as alterações da tabela antes de abrir o cadastro.'); empresaForm(empresa(b.dataset.ed), true); });
  $$('[data-tt]').forEach(x => x.onchange = () => { muda(x.dataset.tt, { tipoCliente: x.value }); re(); });
  $$('[data-tp]').forEach(x => x.onchange = () => { muda(x.dataset.tp, { periodicidade: x.value }); re(); });
  $$('[data-ck]').forEach(x => x.onchange = () => { x.checked ? TES.add(x.dataset.ck) : TES.delete(x.dataset.ck); re(); });
  $('#tTd').onchange = ev => { TES = new Set(ev.target.checked ? l.map(e => e.id) : []); re(); };
  if ($('#tSg')) $('#tSg').onclick = () => { sug.forEach(e => TEA[e.id] = { tipoCliente: tipoCli(e), periodicidade: e.periodicidade }); re(); };
  if ($('#lTp')) { $('#lTp').onchange = () => { const x = TIPOS_CLI[$('#lTp').value] || []; $('#lPr').hidden = !x.length; $('#lPr').innerHTML = op('', 'Frequência…', '') + x.map(p => op(p, p, '')).join(''); };
    $('#lAp').onclick = () => { const t = $('#lTp').value, p = $('#lPr').value; if (!t) return toast('Escolha o tipo.'); if (TIPOS_CLI[t].length && !p) return toast('Escolha a frequência.'); TES.forEach(id => muda(id, { tipoCliente: t, periodicidade: p })); TES.clear(); re(); }; }
  if ($('#tX')) $('#tX').onclick = () => { TEA = {}; re(); };
  if ($('#tOk')) $('#tOk').onclick = async () => {
    const falta = Object.keys(TEA).filter(id => TEA[id].tipoCliente && TEA[id].tipoCliente !== 'Serviço pontual' && !TEA[id].periodicidade);
    if (falta.length) return toast(`Escolha a frequência de: ${falta.slice(0, 3).map(id => nomeEmp(empresa(id))).join(', ')}${falta.length > 3 ? ` e mais ${falta.length - 3}` : ''}.`, 6000);
    if (!navigator.onLine) return toast('Para salvar é preciso estar conectado. As alterações continuam na tela.'); if (servidorVelho()) return toast('Atualize antes o servidor (Código.gs, versão ' + VERSAO_SERVIDOR + ').', 6000);
    let n; try { n = await call('Salvando…', 'salvarAtendimentos', S.token, Object.keys(TEA).map(id => Object.assign({ id }, TEA[id]))); } catch (x) { return; }
    TEA = {}; TES.clear(); SUJO = false; busy(true, 'Atualizando…'); try { await sincronizar(); await esperarSync(); } finally { busy(false); } toast(`${n} empresa(s) atualizada(s)`); re();
  };
}
/* Cadastro de uma empresa pela tela (administrador): nova ou edição */
const EMP_CAMPOS = [['fantasia', 'Nome fantasia *'], ['razao', 'Razão social'], ['cnpj', 'CNPJ', 'numeric'], ['cnae', 'CNAE'], ['atividade', 'Atividade principal'], ['grau', 'Grau de risco'], ['fone', 'Telefone', 'tel'], ['celular', 'Celular', 'tel'], ['email', 'E-mail', 'email'],
  ['cep', 'CEP', 'numeric'], ['logradouro', 'Rua / avenida'], ['numero', 'Número'], ['bairro', 'Bairro'], ['cidade', 'Cidade'], ['uf', 'UF'], ['codigo', 'Código na planilha de empresas']];
/* Tipo de atendimento: define quais periodicidades de visita valem */
const TIPOS_CLI = { 'Consultoria': ['Diária', 'Semanal', 'Quinzenal', 'Mensal', 'Bimestral'], 'GRO': ['Trimestral', 'Semestral'], 'Serviço pontual': [] };
const tipoCli = e => e.tipoCliente || Object.keys(TIPOS_CLI).find(t => TIPOS_CLI[t].includes(e.periodicidade)) || '';
const htmlTipo = (e, dis) => `<div class="f"><label for="tcT">Tipo de atendimento</label><select id="tcT" ${dis ? 'disabled' : ''}>${['', ...Object.keys(TIPOS_CLI)].map(t => `<option value="${t}" ${tipoCli(e) === t ? 'selected' : ''}>${t || '— não definido —'}</option>`).join('')}</select></div><div class="f" id="tcD"><label for="tcP">Frequência das visitas</label><select id="tcP" ${dis ? 'disabled' : ''}></select></div>`;
function ligaTipo(e) {
  const f = () => { const t = $('#tcT').value, ant = $('#tcP').value || e.periodicidade || '', l = t ? TIPOS_CLI[t] : PERIODOS, ops = tipoCli(e) === t && e.periodicidade && t !== 'Serviço pontual' && !l.includes(e.periodicidade) ? l.concat(e.periodicidade) : l;
    $('#tcP').innerHTML = `<option value="">— escolha —</option>` + ops.map(p => `<option value="${esc(p)}" ${ant === p ? 'selected' : ''}>${esc(p)}${p === 'Bimestral' ? ' (a cada 2 meses)' : ''}</option>`).join(''); $('#tcD').hidden = t === 'Serviço pontual'; };
  $('#tcT').onchange = f; f();
}
/* devolve os campos para gravar, ou null se faltar a frequência */
function lerTipo() { const t = $('#tcT').value, p = t === 'Serviço pontual' ? '' : $('#tcP').value; if (t && t !== 'Serviço pontual' && !p) { toast('Escolha a frequência das visitas.'); return null; } return { tipoCliente: t, periodicidade: p }; }
function empresaForm(e, ficar) {
  if (!isAdm()) return; const novo = !e, d = e || {}, dig = t => String(t || '').replace(/\D/g, '');
  dialogo(`<h3 style="margin-top:0">${novo ? 'Nova empresa' : 'Editar cadastro'}</h3><div class="in2" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">${EMP_CAMPOS.map(([k, t, m]) => `<div class="f"><label for="e_${k}">${t}</label>${k === 'grau' ? `<select id="e_grau">${['', '1', '2', '3', '4'].concat(d.grau && !/^[1-4]$/.test(d.grau) ? [d.grau] : []).map(g => `<option value="${esc(g)}" ${String(d.grau || '') === g ? 'selected' : ''}>${esc(g) || '—'}</option>`).join('')}</select>` : `<input id="e_${k}" value="${esc(d[k] || '')}" maxlength="${k === 'uf' ? 2 : 200}" autocomplete="off" ${m ? `inputmode="${m}"` : ''}>`}</div>`).join('')}</div>
   <div class="grp">Atendimento</div><div class="in2" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">${htmlTipo(d)}</div>
   <div class="grp">Contrato</div><p class="hint" style="margin-top:0">Só o administrador vê. PDF, Word ou imagem, até 10 MB.</p><div id="eCt"></div><label class="btn"><em class="i i-clipe"></em> <span id="eCn">Anexar contrato</span><input type="file" id="eCa" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" hidden></label>
   <p class="hint">Só o nome é obrigatório; o resto pode ser completado depois. O código evita cadastro repetido quando a planilha for importada.</p>
   <div class="dlgbar">${novo ? '' : '<button class="dan" id="eH">Ocultar empresa</button>'}<button id="eF">Cancelar</button><button class="pri" id="eS">Salvar</button></div>`, fim => {
    $('#eF').onclick = () => fim(); ligaTipo(d); let arq = null;
    $('#eCa').onchange = ev => { const f = ev.target.files[0]; if (!f) return; if (f.size > 10 * 1048576) { ev.target.value = ''; return toast('O arquivo precisa ter até 10 MB.'); } arq = f; $('#eCn').textContent = f.name + ' (será enviado ao salvar)'; };
    const lista = async () => { const b = $('#eCt'); if (novo || !b) return; if (!navigator.onLine) { b.innerHTML = '<p class="hint">Os contratos aparecem quando houver internet.</p>'; return; } if (servidorVelho()) { b.innerHTML = '<p class="hint">Atualize o servidor (Código.gs) para usar os contratos.</p>'; return; }
      b.innerHTML = '<p class="hint">Carregando…</p>'; let l; try { l = await api('contratos', S.token, d.id); } catch (x) { l = null; } if (!b.isConnected) return;
      b.innerHTML = !l ? '<p class="hint">Não foi possível carregar os contratos.</p>' : l.map(c => `<div class="tax"><button type="button" class="lnk" data-ct="${esc(c.chave)}"><em class="i i-doc"></em> ${esc(c.nome)}</button><span>${fmtD(c.em)}</span><button type="button" class="lnk dan" data-cr="${esc(c.chave)}" aria-label="Retirar contrato">✕</button></div>`).join('') || '<p class="hint">Nenhum contrato anexado.</p>';
      $$('[data-ct]').forEach(t => t.onclick = async () => { let f; try { f = await call('Abrindo…', 'baixarContrato', S.token, t.dataset.ct); } catch (x) { return; } const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.b64), c => c.charCodeAt(0))], { type: f.mime })); a.download = l.find(c => c.chave === t.dataset.ct).nome; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); });
      $$('[data-cr]').forEach(t => t.onclick = async () => { if (t.dataset.ok !== '1') { t.dataset.ok = '1'; t.textContent = 'Retirar?'; return; } try { await call('Retirando…', 'retirarContrato', S.token, t.dataset.cr); } catch (x) { return; } lista(); }); };
    lista();
    if ($('#eH')) $('#eH').onclick = async () => { fim(); if (!(await confirma(`Ocultar ${nomeEmp(e)}? Ela sai das buscas e dos avisos em todos os aparelhos. Nada é apagado, e dá para mostrar de novo em Empresas › Empresas ocultas.`, 'Ocultar'))) return;
      await salvarEmpresa(Object.assign({}, e, { ativo: 'Não' })); S.empresaId = ''; await kv.set('empresa', ''); toast('Empresa ocultada'); telaEmpresas(); };
    $('#eS').onclick = async () => {
      const o = {}; EMP_CAMPOS.forEach(([k]) => o[k] = $('#e_' + k).value.trim()); o.uf = o.uf.toUpperCase(); const c = dig(o.cnpj);
      if (!o.fantasia) return toast('Informe o nome da empresa.');
      if (o.cnpj !== (d.cnpj || '')) { if (c && c.length !== 14) return toast('O CNPJ precisa ter 14 números. Se ainda não tiver, deixe em branco.', 5000); o.cnpj = c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'); }
      if (!o.razao) o.razao = o.fantasia;
      const tp = lerTipo(); if (!tp) return; Object.assign(o, tp);
      const outra = (await DB.all('empresas')).find(x => x.id !== d.id && ((c && dig(x.cnpj) === c && o.cnpj !== d.cnpj) || (o.codigo && x.codigo === o.codigo && o.codigo !== d.codigo)));
      if (outra) return toast(`Já existe empresa com este ${c && dig(outra.cnpj) === c ? 'CNPJ' : 'código'}: ${nomeEmp(outra)}${outra.ativo === 'Não' ? ' (oculta)' : ''}.`, 6000);
      $('#eS').disabled = true; const n = Object.assign({}, d, o, { id: d.id || uid(), ativo: 'Sim' }); fim(); await salvarEmpresa(n); toast(novo ? 'Empresa cadastrada' : 'Cadastro atualizado');
      if (arq) { let ok = false; if (navigator.onLine && !servidorVelho()) { busy(true, 'Enviando contrato…'); try { await sincronizar(); await esperarSync(); await api('anexarContrato', S.token, { empresa: n.id, nome: arq.name, b64: await lerB64(arq) }); ok = true; } catch (x) { } finally { busy(false); } }
        toast(ok ? 'Cadastro salvo e contrato anexado' : 'Cadastro salvo, mas o contrato não foi enviado. Anexe de novo em Editar cadastro, com internet.', ok ? 3200 : 7000); }
      if (ficar) empresasTodas(); else await escolher(n.id);
    };
  });
}
async function escolher(id, semAbrir) {
  S.empresaId = id; BUSCA = ''; DENTRO = true; MODAT = ''; menu('empresa');
  await kv.set('empresa', id);
  const rec = ((await kv.get('recentes')) || []).filter(x => x !== id); rec.unshift(id);
  await kv.set('recentes', rec.slice(0, 8));
  if (!semAbrir) home();
}

/* ===================== INÍCIO ===================== */
const MODS = [
  { id: 'rio', ic: 'rio', nome: 'Investigação de acidentes (RIO)', desc: 'Acidentes, incidentes e desvios críticos', ok: true },
  { id: 'cipa', ic: 'cipa', nome: 'CIPA', desc: 'Eleição eletrônica, posse, reuniões e treinamento', ok: true },
  { id: 'inspecao', ic: 'inspecao', nome: 'Inspeções (check lists)', desc: 'Posto, GRO e auditoria geral por NR, com gráfico e PDF', ok: true },
  { id: 'auditoria', ic: 'auditoria', nome: 'Auditorias de segurança', desc: 'Auditoria comportamental e Olhar Seguro, com relatório e plano de ação', ok: true },
  { id: 'dds', ic: 'msg', nome: 'DDS/Campanha', desc: 'Data, tema, fotos e lista de presença', ok: true },
  { id: 'extintor', ic: 'extintor', nome: 'Extintores e hidrantes', desc: 'Opcional: cadastro, validades e inspeção mensal', ok: true },
  { id: 'validade', ic: 'cal', nome: 'Controle de validades', desc: 'PGR, PCMSO, laudos, AVCB, brigada', ok: true },
  { id: 'plano', ic: 'plano', nome: 'Plano de ação integrado', desc: 'Todas as ações da empresa', ok: true },
  { id: 'treinamento', ic: 'cap', nome: 'Treinamentos da empresa', desc: 'Matriz e validades dos funcionários', ok: true },
  { id: 'tarefa', ic: 'check', nome: 'Processos', desc: 'PGR e outros, com etapas, prazos e responsáveis', ok: true },
  { id: 'indicador', ic: 'graf', nome: 'Indicadores', desc: 'Dados mensais da empresa e relatório em PDF', ok: true }
].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));   // sempre em ordem alfabética
const atrasada = a => a.status !== 'Concluída' && a.prazo && a.prazo < hoje();

/* listas em colunas: ações da empresa e ações dos RIOs */
const fonteAc = x => x.tipo === 'plano' ? x.a.origem || 'Plano de ação' : x.a.origem;
const feitaAc = x => x.a.status === 'Concluída';
const linAc = x => { const a = x.a, ok = feitaAc(x), at = atrasada(a); return `<tr class="cl" data-ac="${esc(x.r.id)}" data-i="${x.i === undefined ? '' : x.i}"><td><b>${esc(a.acao)}</b></td><td data-l="Fonte">${esc(fonteAc(x))}</td><td data-l="Solicitante">${esc(nomeUsr(x.r.criadoPorId))}</td><td data-l="Executante">${esc(a.responsavel) || '—'}</td><td data-l="Data prevista" class="${at ? 'atras' : ''}">${fmtD(a.prazo) || '—'}</td><td data-l="Data realizada">${ok ? fmtD(x.feita) : '—'}</td><td data-l="Situação"><span class="tag ${ok ? 's-ok' : at ? 's-nc' : a.status === 'Em andamento' ? 's-pe' : 's-ab'}">${at ? 'Atrasada' : esc(a.status || 'Aberta')}</span></td></tr>`; };
const tabCol = (cols, lin) => lin.length ? `<div class="plista"><table class="tpend"><thead><tr>${cols.map(t => `<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${lin.join('')}</tbody></table></div>` : '';
const tabAc = l => tabCol(['Atividade', 'Fonte', 'Solicitante', 'Executante', 'Data prevista', 'Data realizada', 'Situação'], l.map(linAc));

let HQ = '', HQE = '';   // quadro aberto na página da empresa e de qual empresa
function home() {
  if (S.token && ehCliente()) return indLista();
  if (!S.empresaId || !empresa(S.empresaId)) return telaEmpresas();
  VIEW = home; SUJO = false; DENTRO = true; MODAT = ''; menu('empresa');
  const e = empresa(S.empresaId);
  $('#empTopo').textContent = nomeEmp(e);
  const rios = regsEmp('rio'), rasc = rascTodos(e.id), riosAb = rasc.length, riosAc = rios.filter(r => rioSt(r.dados) === 'ac');
  const acoes = acoesIntegradas().map(x => x.a), abertas = acoes.filter(a => a.status !== 'Concluída'), atr = abertas.filter(atrasada).length;
  const conflitos = S.fila.filter(f => f.erro).length;
  // pedidos desta empresa: os que aguardam e os respondidos nos últimos 30 dias
  const solEmp = perm().sol ? solTodas().filter(r => r.empresa === e.id && (stSol(r) === 'Pendente' || (r.dados.status !== 'Cancelada' && r.dados.data >= addDias(hoje(), -30)))) : [], solP = solEmp.filter(r => stSol(r) === 'Pendente');
  const exL = extLinhas(S.empresaId), exVe = exL.filter(x => x.venc), exA = exL.filter(x => x.av && !x.venc), exV = exVe.length;
  const val = validadesDe(S.empresaId), vv = val.filter(x => x.st === 'vencido'), va = val.filter(x => x.st === 'avencer');
  const cipaN = alertasCipa().filter(x => x.emp === e.id && x.atr).length, trN = perm().trei ? validTr(e.id).filter(x => stTr(x)[2] === 0).length : 0;
  // quadros do topo: tocar abre a lista ali mesmo, e cada linha abre o item
  if (HQE !== e.id) { HQ = ''; HQE = e.id; }
  // executante da solicitação: quem foi escalado no cronograma; antes de alocar, ainda não existe
  const respSol = r => { const n = [...new Set(alocSol(r).map(a => a.modulo === 'servico' ? equipeServ(a.dados) : nomeUsr(a.dados.tecnico)))].filter(Boolean).join(', '); return n || (stSol(r) === 'Pendente' ? 'A definir' : '—'); };
  const prevSol = r => { const v = visitaSol(r); return stSol(r) === 'Alocada' && v ? quando(v) : `${fmtD(r.dados.data)} às ${r.dados.hora}`; };
  const feitaSol = r => { const v = stSol(r) === 'Alocada' && alocSol(r).find(a => ['Realizada', 'Realizado'].includes(a.dados.status)); return v ? (v.modulo === 'servico' ? fimServ(v.dados) : v.dados.data) : ''; };
  const sitSol = r => feitaSol(r) ? '<span class="tag s-ok">Realizada</span>' : stSol(r) === 'Alocada' ? (alocSol(r).some(a => ['Não realizada', 'Não realizado', 'Realizada em outra empresa'].includes(a.dados.status)) ? '<span class="tag s-nc">Não realizada</span>' : '<span class="tag s-pe">Alocada</span>') : tagSol(r);
  const tabSol = l => tabCol(['Atividade', 'Solicitante', 'Executante', 'Data prevista', 'Data realizada', 'Situação'], l.map(r => `<tr class="cl" data-sol="${esc(r.id)}"><td><b>${esc(txtSol(r))}</b></td><td data-l="Solicitante">${esc(nomeUsr(r.criadoPorId))}</td><td data-l="Executante">${esc(respSol(r))}</td><td data-l="Data prevista">${esc(prevSol(r))}</td><td data-l="Data realizada">${fmtD(feitaSol(r)) || '—'}</td><td data-l="Situação">${sitSol(r)}</td></tr>`));
  // no fim da lista, as concluídas nos últimos 30 dias, para mostrar a data realizada (não entram no número do quadro)
  const abX = acoesIntegradas().filter(x => !feitaAc(x)).sort((x, y) => (x.a.prazo || '9').localeCompare(y.a.prazo || '9')).concat(acoesIntegradas().filter(x => feitaAc(x) && x.feita >= addDias(hoje(), -30)).sort((x, y) => y.feita.localeCompare(x.feita)));
  const quadros = [
    ...(podePend() ? [{ k: 'pend', t: 'Pendências da equipe', tit: 'Pendências da equipe Romseg', n: pendencias(e.id).length, d: 'O que a equipe da Romseg ainda precisa resolver neste cliente: pendências registradas, ações com responsável da equipe, inspeções e registros do Olhar Seguro não finalizados, RIOs com ação em aberto, CIPA atrasada, etapas do PGR, visitas sem confirmação, campanhas atrasadas e lista de funcionários há mais de 30 dias sem atualizar.', html: listaPend(e.id) }] : []),
    { k: 'ab', t: 'Ações abertas', d: 'Medidas do plano de ação da empresa ainda não concluídas; as atrasadas aparecem primeiro. Vêm dos RIOs, do Olhar Seguro, das auditorias comportamentais, dos extintores, das reuniões da CIPA e do que foi lançado direto no Plano de ação.', n: abertas.length, sub: atr ? `${atr} ${atr === 1 ? 'atrasada' : 'atrasadas'}` : '', lin: [], html: tabAc(abX), vazio: 'Nenhuma ação aberta.' },
    { k: 'rio', t: 'RIOs em aberto', d: 'RIO em aberto é o que foi começado e ainda não foi salvo. Os já salvos aparecem aqui enquanto tiverem ação em aberto.', n: riosAb, sub: riosAc.length ? `${riosAc.length} com ação em aberto` : '', lin: rasc.map(linRasc).concat(riosAc.map(r => `<tr class="cl" data-rio="${esc(r.id)}"><td><b>RIO ${numStr(r.dados)}</b> · ${esc(r.dados.tipoOcorr)}<br><span class="hint">${esc([fmtD(r.dados.data), r.dados.nome, r.dados.local].filter(Boolean).join(' · '))}</span></td><td>${tagRio(r.dados)}</td></tr>`)), vazio: 'Nenhum RIO em aberto nem com ação em aberto.' },
    { k: 'val', t: 'Validades em alerta', d: `Documentos da empresa vencidos ou que vencem em até ${DIAS_AVISO} dias (CIPA: ${DIAS_CIPA} dias).`, n: vv.length + va.length, lin: vv.concat(va).sort((a, b) => a.d.vencimento.localeCompare(b.d.vencimento)).map(x => `<tr class="cl" data-vd="${esc(x.doc.nome)}"><td><b>${esc(x.doc.nome)}</b><br><span class="hint">Vencimento: ${fmtD(x.d.vencimento)}</span></td><td>${tagVal(x)}</td></tr>`), vazio: `Nenhum documento vencido ou perto de vencer.` },
    // só aparece se houver extintor ou hidrante vencido
    ...(exV ? [{ k: 'ext', t: exVe.every(x => ehHid(x.d)) ? 'Hidrantes vencidos' : exVe.some(x => ehHid(x.d)) ? 'Extintores e hidrantes vencidos' : 'Extintores vencidos', d: `Recarga, teste hidrostático ou teste das mangueiras vencidos${exA.length ? `, e os que vencem em até ${EXT_AVISO} dias` : ''}. Toque no equipamento para abrir.`, n: exV, sub: exA.length ? `${exA.length} a vencer` : '', lin: [], html: tabCol(['Equipamento', 'Local', 'Validade'], exVe.concat(exA).map(x => `<tr class="cl" data-exq="${esc(x.r.id)}"><td><b>${esc(extNome(x.d))}</b>${ehHid(x.d) ? '' : `<br><span class="hint">${esc([x.d.tipo, x.d.cap].filter(Boolean).join(' · '))}</span>`}</td><td data-l="Local">${esc(x.d.local)}</td><td data-l="Validade">${extTagV(x.v.filter(y => y.st)).replace(/white-space:nowrap/g, 'white-space:normal')}</td></tr>`)) }] : []),
    ...(perm().sol ? [{ k: 'sol', t: 'Solicitações', d: 'Pedidos de visitas ou serviços.', tit: 'Solicitações desta empresa', n: solP.length, lin: [], html: tabSol(solP.concat(solEmp.filter(r => !solP.includes(r)))), vazio: 'Nenhuma solicitação aguardando nem respondida nos últimos 30 dias.' }] : [])], qAb = quadros.find(q => q.k === HQ);
  $('#view').innerHTML = `
   <div class="cab"><div><small>Empresa em atendimento</small><h1>${esc(nomeEmp(e))}</h1></div><div class="cbtns">${perm().sol ? '<button id="bSol">Solicitar visita ou serviço</button>' : ''}${isAdm() ? '<button id="bEdE">Editar cadastro</button>' : ''}<button id="bTroca">Trocar empresa</button></div></div>
   <p class="hint" style="margin:-18px 0 22px">${esc(e.razao || '')}${e.cnpj ? ' · CNPJ ' + esc(e.cnpj) : ''}${e.cnae ? ' · CNAE ' + esc(e.cnae) : ''}${e.grau ? ' · Grau de risco ' + esc(e.grau) : ''}${tipoCli(e) ? ' · ' + esc(tipoCli(e)) + (e.periodicidade && tipoCli(e) !== 'Serviço pontual' ? ' (' + esc(e.periodicidade.toLowerCase()) + ')' : '') : ''}</p>
   <div class="cards ab">${quadros.map(q => `<button class="card ${q.n ? 'alert' : ''}" data-q="${q.k}" aria-expanded="${HQ === q.k}"><b>${q.n}</b><span>${q.t}</span>${q.sub ? `<span class="csub">${q.sub}</span>` : ''}</button>`).join('')}</div>
   ${qAb ? `<div class="sec qab" id="qAb"><h2>${qAb.tit || qAb.t}<button class="sm" id="qFe">Fechar</button></h2><p class="hint" style="padding:0 20px 12px;margin:0">${qAb.d}</p>${qAb.html ? qAb.html : qAb.lin.length ? `<table class="list"><tbody>${qAb.lin.join('')}</tbody></table>` : `<p class="hint" style="padding:4px 20px 16px;margin:0">${qAb.vazio}</p>`}</div>` : ''}
   ${conflitos ? `<div class="erro"><em class="i i-alerta"></em> ${conflitos} alteração(ões) não puderam ser enviadas. <a href="#" id="lPend">Ver detalhes</a></div>` : ''}
   ${quadroVisitas(e)}
   ${(() => { const i = funInfo(e.id), n = funAtr(e.id); return `<div class="grp">Lista de funcionários</div><button class="tile solto" id="bFun"><div class="ic"><em class="i i-cipa"></em></div><div style="flex:1"><b>${i ? 'Última atualização: ' + fmtD(i.em) : 'Nenhuma lista enviada ainda'}</b><span>${i ? `${fmtN(i.n)} ${i.n === 1 ? 'funcionário' : 'funcionários'}` : 'Toque para baixar o modelo e importar a lista'}</span>${n ? `<div style="margin-top:6px"><i class="badge" style="margin:0">Há ${n} dias sem atualizar</i></div>` : ''}</div>${SETA}</button>`; })()}
   <div class="grp">Módulos</div>
   <div class="tiles">${modsPode().map(m => `<button class="tile ${m.ok ? '' : 'off'}" data-m="${m.id}"><div class="ic"><em class="i i-${m.ic}"></em></div><div><b>${esc(m.nome)}</b><span>${esc(m.desc)}</span></div>${m.id === 'plano' && atr ? `<i class="badge">${atr} atrasada(s)</i>` : m.id === 'cipa' && cipaN ? `<i class="badge">${cipaN} em atraso</i>` : m.id === 'treinamento' && trN ? `<i class="badge">${trN} vencido(s)</i>` : m.id === 'extintor' && exV ? `<i class="badge">${exV} vencido(s)</i>` : m.id === 'validade' && vv.length ? `<i class="badge">${vv.length} vencido(s)</i>` : m.id === 'rio' && riosAb ? `<span class="tag s-ab">${riosAb} em aberto</span>` : m.id === 'rio' && riosAc.length ? `<span class="tag s-pe">${riosAc.length} com ação em aberto</span>` : ''}${m.ok ? SETA : '<span class="hint">Em construção</span>'}</button>`).join('')}</div>`;
  $$('#view [data-sol]').forEach(t => t.onclick = () => solDet(S.registros.find(r => r.id === t.dataset.sol)));
  const abreQ = k => { const y = window.scrollY; HQ = k; home(); window.scrollTo(0, y); };
  $$('#view [data-q]').forEach(b => b.onclick = () => { const k = b.dataset.q; abreQ(HQ === k ? '' : k); const f = $(`[data-q="${k}"]`); if (f) f.focus({ preventScroll: true }); });
  if ($('#qFe')) $('#qFe').onclick = () => abreQ('');
  $$('#view [data-ac]').forEach(t => t.onclick = () => abreAcao(t.dataset.ac, t.dataset.i, home));
  $$('#view [data-rio]').forEach(t => t.onclick = () => rioForm(t.dataset.rio)); $$('#view [data-rasc]').forEach(t => t.onclick = () => rioForm('', t.dataset.rasc));
  $$('#view [data-exq]').forEach(t => t.onclick = () => extFicha(t.dataset.exq));
  $$('#view [data-vd]').forEach(t => t.onclick = () => validadeForm(t.dataset.vd));
  if ($('#bFun')) $('#bFun').onclick = () => { indForm(hoje().slice(0, 7)); const x = $('#iFs'); if (x) x.scrollIntoView({ block: 'center' }); };
  if ($('#bEdE')) $('#bEdE').onclick = () => empresaForm(empresa(S.empresaId));
  $('#bTroca').onclick = telaEmpresas; ligaPend(home); if ($('#bSol')) $('#bSol').onclick = () => solForm(null, S.empresaId);
  if ($('#bHistV')) $('#bHistV').onclick = () => relatorioVisitas([e], nomeEmp(e));
  if ($('#bCfgV')) $('#bCfgV').onclick = () => contratoForm(e);
  $$('#qVis [data-v]').forEach(b => b.onclick = () => abrirVisita(S.registros.find(r => r.id === b.dataset.v)));
  if ($('#lPend')) $('#lPend').onclick = ev => { ev.preventDefault(); telaSync(); };
  $$('[data-m]').forEach(b => b.onclick = () => abreMod(b.dataset.m));
  window.scrollTo(0, 0);
}
function topo(t) { return `<div class="ttl"><button id="bVolta"><em class="i i-volta"></em> Voltar</button><h2>${esc(t)}</h2></div>`; }
async function sairTela(fn) {
  if (SUJO && rioNaoSalvo()) { let ok = false; try { ok = await guardaRasc(); } catch (e) { } if (ok) { SUJO = false; enviaRasc().catch(() => { }); toast('RIO não salvo: ficou em aberto para você continuar neste aparelho.', 5000); return fn(); } }
  if (SUJO && !(await confirma('Há alterações não salvas. Sair mesmo assim?', 'Sair'))) return; SUJO = false; fn(); }
function ligaVolta(fn) { const b = $('#bVolta'); if (b) b.onclick = () => sairTela(fn || home); }
function tituloReg(r) { if (!r) return ''; const d = r.dados || {}; return r.modulo === 'campanha' ? 'Cronograma de campanhas – ' + (d.tema || '') : r.modulo === 'dds' ? (ddsVale(r) ? '' : 'Desconsiderada: ') + ddsTipo(r) + ' – ' + fmtD(d.data) + ' – ' + (d.tema || '') : r.modulo === 'extintor' ? (d.k === 'insp' ? 'Inspeção de extintores – ' + mesExt(d.mes) : extNome(d) + ' – ' + (d.local || '')) : r.modulo === 'comportamental' ? 'Auditoria comportamental – ' + fmtD(d.data) + ' – ' + (d.setor || '') : r.modulo === 'riorasc' ? 'RIO em aberto (não salvo)' : r.modulo === 'servico' ? 'Serviço – ' + fmtD(d.data) + ' – ' + nomeEmp(empresa(d.empresa)) : r.modulo === 'agenda' ? 'Cronograma – ' + fmtD(d.data) + ' – ' + ondeVisita(d) : r.modulo === 'treinamento' ? 'Treinamento – ' + (d.curso || d.nome || 'acompanhamento') : r.modulo === 'tarefa' ? 'Processo – ' + (d.k === 'modelo' ? 'tipo ' + d.nome : (modTar(d) || {}).nome || '') : r.modulo === 'pgrcampo' ? 'PGR – campo: ' + (d.setor || '') + ' / ' + (d.funcao || '') : r.modulo === 'pgrentrev' ? 'PGR – check list de riscos psicossociais' : r.modulo === 'pgrcliente' ? 'PGR – formulário do cliente' : r.modulo === 'solicitacao' ? 'Solicitação – ' + d.tipo + ' em ' + fmtD(d.data) : r.modulo === 'pendencia' ? 'Pendência – ' + String(d.texto || '').slice(0, 60) : r.modulo === 'interno' ? 'Controle interno – ' + (d.nome || '') : r.modulo === 'indicador' ? 'Dados mensais – ' + mesExt(d.mes) : r.modulo === 'auditoria' ? 'Olhar Seguro – ' + fmtD(d.data) : r.modulo === 'validade' ? 'Validade – ' + (d.doc || '') : r.modulo === 'cipa' ? (d.tipo === 'reuniao' ? 'CIPA – reunião ' + fmtD(d.data) : d.tipo === 'urna' ? 'CIPA – ' + (d.nome || 'urna') : d.tipo === 'cipistas' ? 'CIPA – lista de cipistas atuais' : titG(d)) : r.modulo === 'inspecao' ? 'Inspeção – ' + fmtD(d.data) + ' – ' + ((CHECKLISTS[d.modelo] || {}).nome || '') : r.modulo === 'rio' ? 'RIO ' + numStr(d) + ' – ' + (d.tipoOcorr || '') + (d.local ? ' – ' + d.local : '') : d.acao || d.titulo || d.descricao || r.modulo; }

/* ===================== DDS/CAMPANHA =====================
   A técnica escolhe o tipo (DDS ou Campanha), registra a data, o tema e anexa foto e/ou lista de presença. Cada anexo guarda em "k" se é foto ou lista. */
let DDQ = '';
const ddsVale = r => !('desc' in r.dados);   // desc: decisão de não fazer uma campanha programada (ver campDesc); não é DDS nem campanha feita
const ddsTipo = r => r.dados.tipo === 'Campanha' ? 'Campanha' : 'DDS', soDds = l => l.filter(r => ddsTipo(r) === 'DDS'), soCamp = l => l.filter(r => ddsTipo(r) === 'Campanha');
const ddsQtd = l => { const a = soDds(l).length, b = l.length - a; return [a && `${a} DDS`, b && `${b} ${b === 1 ? 'campanha' : 'campanhas'}`].filter(Boolean).join(' e '); };
const ddsNome = r => `${r.dados.data}|${r.criado || ''}`;
function ddsLista() {
  VIEW = ddsLista; SUJO = false; modAt('dds');
  const l = regsEmp('dds').filter(ddsVale).sort((a, b) => ddsNome(b).localeCompare(ddsNome(a))), mes = hoje().slice(0, 7), n = ddsQtd(l.filter(r => r.dados.data.slice(0, 7) === mes)), q = norm(DDQ), v = l.filter(r => !q || norm(r.dados.tema).includes(q));
  const conta = (r, k) => (r.dados.anexos || []).filter(a => a.k === k).length, tem = (x, um, mais) => x ? `${x} ${x === 1 ? um : mais}` : '—';
  $('#view').innerHTML = topo('DDS/Campanha') + `
   <p class="hint" style="margin-top:-6px">${esc(nomeEmp(empresa(S.empresaId)))} · ${n ? `Neste mês: ${n}.` : 'Nada registrado neste mês.'}</p>
   <div class="cbtns" style="margin-bottom:14px">${perm().lancar ? '<button class="pri" id="dN1">+ Novo registro</button>' : ''}${l.length ? '<button id="dR"><em class="i i-doc"></em> Relatório por período</button>' : ''}${l.length > 5 ? `<input id="dQ" placeholder="Buscar pelo tema" aria-label="Buscar pelo tema" value="${esc(DDQ)}" style="max-width:280px">` : ''}</div>
   ${htmlCampEmp(S.empresaId)}
   ${v.length ? tabCol(['Tema', 'Tipo', 'Data', 'Fotos', 'Lista de presença', 'Registrado por'], v.map(r => `<tr class="cl" data-id="${esc(r.id)}"><td><b>${esc(r.dados.tema)}</b>${r._pendente ? ' <span class="tag s-na"><em class="i i-relogio"></em></span>' : ''}</td><td data-l="Tipo">${ddsTipo(r)}</td><td data-l="Data">${fmtD(r.dados.data)}</td><td data-l="Fotos">${tem(conta(r, 'foto'), 'foto', 'fotos')}</td><td data-l="Lista de presença">${tem(conta(r, 'lista'), 'arquivo', 'arquivos')}</td><td data-l="Registrado por">${esc(nomeUsr(r.criadoPorId))}</td></tr>`)) : `<div class="sec"><p class="hint" style="padding:18px 20px;margin:0">${q ? 'Nenhum registro com este tema.' : 'Nenhum DDS ou campanha registrado nesta empresa.'}</p></div>`}${htmlCampDesc(S.empresaId)}`;
  const campId = id => S.registros.find(r => r.id === id);
  $$('[data-cr]').forEach(b => b.onclick = () => registraCamp(campId(b.dataset.cr), S.empresaId)); $$('[data-cq]').forEach(b => b.onclick = () => { campResolve(campId(b.dataset.cq), S.empresaId, ddsLista); $('#kD').click(); });
  $$('[data-cz]').forEach(b => b.onclick = async () => { const x = campId(b.dataset.cz); await salvarRegistro('dds', x.id, x.dados.data, Object.assign({}, x.dados, { desc: false }), x.empresa); toast('A campanha voltou a ficar programada'); ddsLista(); });
  ligaVolta(); if ($('#dN1')) $('#dN1').onclick = () => ddsForm(); if ($('#dR')) $('#dR').onclick = ddsRel;
  if ($('#dQ')) $('#dQ').oninput = e => { DDQ = e.target.value; const p = e.target.selectionStart; ddsLista(); $('#dQ').focus(); $('#dQ').setSelectionRange(p, p); };
  $$('tr[data-id]').forEach(t => t.onclick = () => ddsForm(S.registros.find(r => r.id === t.dataset.id)));
  window.scrollTo(0, 0);
}
const empsVis = (resp, d, outra) => (resp === 'outra' ? [outra] : d.empresas || []).filter(empresa);
/* temas sem repetir (maiúsculas, acentos e espaços não contam), com as datas de cada um */
const ddsTemas = l => { const m = {}; l.slice().sort((a, b) => ddsNome(a).localeCompare(ddsNome(b))).forEach(r => { const k = ddsTipo(r) + norm(r.dados.tema).replace(/\s+/g, ' ').trim(); (m[k] = m[k] || { tipo: ddsTipo(r), tema: r.dados.tema, datas: [] }).datas.push(r.dados.data); }); return Object.values(m); };
/* divide a lista em páginas pela altura estimada de cada linha */
function rpGrupos(l, alt, max1, max) { const g = []; let h = 0; l.forEach(x => { const a = alt(x); if (!g.length || h + a > (g.length === 1 ? max1 : max)) { g.push([]); h = 0; } g[g.length - 1].push(x); h += a; }); return g; }
/* foto pronta para o PDF: redesenhada no tamanho em que vai sair. Mais leve, e não depende de o aparelho decodificar a original na hora de gerar */
const fotoRel = (src, max) => new Promise(ok => { const i = new Image(); i.onerror = () => ok(''); i.onload = () => { try { const q = Math.min(1, max / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(i.naturalWidth * q)); c.height = Math.max(1, Math.round(i.naturalHeight * q)); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(i, 0, 0, c.width, c.height); ok(c.toDataURL('image/jpeg', .88)); } catch (e) { ok(''); } }; i.src = src; });
function ddsRel() {
  const h = hoje();
  dialogo(`<h3 style="margin-top:0">Relatório de DDS e campanhas</h3><p class="hint">${esc(nomeEmp(empresa(S.empresaId)))}</p>
   <div class="in2"><div class="f"><label for="rD">De</label><input type="date" id="rD" value="${h.slice(0, 7)}-01"></div><div class="f"><label for="rA">Até</label><input type="date" id="rA" value="${h}"></div></div>
   <div class="opts" style="margin-top:10px"><label><input type="checkbox" id="rF1" checked>Incluir as fotos e as listas de presença</label></div><p class="hint" id="rN" style="margin-bottom:0"></p>
   <div class="dlgbar"><button id="rF">Cancelar</button><button class="pri" id="rI"><em class="i i-doc"></em> Baixar PDF</button></div>`, fim => {
    const sel = () => { const de = $('#rD').value, ate = $('#rA').value; return regsEmp('dds').filter(r => ddsVale(r) && de && ate && r.dados.data >= de && r.dados.data <= ate).sort((a, b) => ddsNome(a).localeCompare(ddsNome(b))); };
    const conta = () => { const n = sel().length, qt = ddsQtd(sel()); $('#rN').textContent = $('#rD').value > $('#rA').value ? 'A data inicial está depois da final.' : n ? `No período: ${qt}.` : 'Nenhum registro no período.'; $('#rI').disabled = !n; }; conta(); $('#rD').onchange = $('#rA').onchange = conta;
    $('#rF').onclick = () => fim();
    $('#rI').onclick = async () => {
      const l = sel(), de = $('#rD').value, ate = $('#rA').value, img = $('#rF1').checked; if (!l.length) return; fim();
      const e = empresa(S.empresaId), per = `${fmtD(de)} a ${fmtD(ate)}`, W = r => r.dados.anexos || [], q = (r, k) => W(r).filter(a => a.k === k), pg = [];
      const kpi = (v, t) => `<div class="rpK"><b style="color:${RP.nav}">${v}</b><span>${t}</span></div>`, tx = r => [q(r, 'foto').length ? (n => `${n} ${n === 1 ? 'foto' : 'fotos'}`)(q(r, 'foto').length) : '', q(r, 'lista').length ? 'lista de presença' : ''].filter(Boolean).join(' e ') || 'Sem anexo';
      const f = {}; let falta = 0, pdfs = 0;
      if (img) {
        const its = l.flatMap(r => W(r).map(a => Object.assign({ r }, a))), ehPdf = a => /pdf/.test(a.mime), im = its.filter(a => !ehPdf(a)); pdfs = its.length - im.length;
        busy(true, 'Abrindo fotos…');
        try { for (let i = 0; i < im.length; i += 4) { const p = im.slice(i, i + 4), m = await obterMidias(p.map(a => a.chave)); for (const a of p) if (m[a.chave]) f[a.chave] = await fotoRel(m[a.chave], a.k === 'lista' ? 1400 : 760); } } catch (x) { } finally { busy(false); }
        falta = im.filter(a => !f[a.chave]).length;
      }
      // arquivo que não pode aparecer continua no relatório, com o motivo escrito no lugar da imagem
      const dentro = (x, mini) => f[x.chave] ? `<img src="${f[x.chave]}" alt="" style="max-width:100%;max-height:100%;display:block">` : `<div style="font-size:${mini ? '10.5' : '12.5'}px;line-height:1.3;color:#46554f;text-align:center;padding:0 ${mini ? 6 : 16}px;word-break:break-word"><b>${esc(mini && x.nome.length > 30 ? x.nome.slice(0, 29) + '…' : x.nome)}</b><br>${/pdf/.test(x.mime) ? 'Arquivo em PDF. Abra pelo registro, no portal.' : 'A imagem não abriu. Gere de novo com internet.'}</div>`;
      const kpis = `<div class="rpKp">${kpi(soDds(l).length, 'DDS realizados')}${kpi(soCamp(l).length, 'Campanhas realizadas')}${kpi(new Set(l.map(r => norm(r.dados.tema).replace(/\s+/g, ' ').trim())).size, 'Temas trabalhados')}${kpi(l.filter(r => q(r, 'lista').length).length, 'Com lista de presença')}</div>`, sub = i => i ? 'Continuação' : `Período de ${per}`;
      if (img) {   // com fotos: cada uma ao lado do tema; as listas de presença vão no fim, em tamanho que dê para ler
        const g = rpGrupos(l, r => 18 + Math.max(Math.ceil(q(r, 'foto').length / 2) * 119, 40 + 18 * Math.ceil(r.dados.tema.length / 38)), 760, 850);
        g.forEach((x, i) => pg.push(['Relatório de DDS e campanhas', sub(i), `${i ? '' : kpis}<table class="rpTb rpEs"><tr><th style="width:88px">Data</th><th>Tema</th><th style="width:318px">Fotos</th></tr>${x.map(r => `<tr><td>${fmtD(r.dados.data)}<br><span style="color:#5a6963">${ddsTipo(r)}</span></td><td><b style="font-size:13px">${esc(r.dados.tema)}</b><div style="color:#5a6963;margin-top:4px">Registrado por ${esc(nomeUsr(r.criadoPorId))}${q(r, 'lista').length ? '<br>Lista de presença no fim do relatório' : ''}</div></td><td>${q(r, 'foto').length ? `<div style="display:flex;flex-wrap:wrap;gap:8px">${q(r, 'foto').map(a => `<div style="width:147px;height:111px;background:#f3f7f5;border-radius:6px;display:flex;align-items:center;justify-content:center;overflow:hidden">${dentro(a, 1)}</div>`).join('')}</div>` : '<span style="color:#5a6963">Sem foto</span>'}</td></tr>`).join('')}</table>`]));
        const a = l.flatMap(r => q(r, 'lista').map(x => Object.assign({ r }, x)));
        for (let i = 0; i < a.length; i += 2) pg.push(['Listas de presença', `Período de ${per}`, a.slice(i, i + 2).map(x => `<div style="height:434px;border:1px solid #e4eae7;border-radius:10px;padding:8px;margin-bottom:14px"><div style="height:382px;background:#f3f7f5;border-radius:6px;display:flex;align-items:center;justify-content:center;overflow:hidden">${dentro(x)}</div><div style="font-size:11.5px;margin-top:6px;height:30px;overflow:hidden"><b>${fmtD(x.r.dados.data)}</b> · ${ddsTipo(x.r)} · ${esc(x.r.dados.tema)}</div></div>`).join('')]);
      } else rpGrupos(l, r => 14 + 16 * Math.max(Math.ceil(r.dados.tema.length / 36), 2), 760, 850).forEach((x, i) => pg.push(['Relatório de DDS e campanhas', sub(i), `${i ? '' : kpis}<table class="rpTb rpEs"><tr><th style="width:80px">Data</th><th style="width:80px">Tipo</th><th>Tema</th><th style="width:150px">Registrado por</th><th style="width:140px">Anexos</th></tr>${x.map(r => `<tr><td>${fmtD(r.dados.data)}</td><td>${ddsTipo(r)}</td><td>${esc(r.dados.tema)}</td><td>${esc(nomeUsr(r.criadoPorId))}</td><td>${tx(r)}</td></tr>`).join('')}</table>`]));
      const foi = await pdfRel(CSS_ESQ + rpFolhas(e, 'Relatório de DDS e campanhas', pg), 'DDS_e_campanhas_' + de + '_a_' + ate + '_' + nomeEmp(e).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf');
      if (foi && (falta || pdfs)) toast([falta ? `${falta} imagem(ns) não abriram. Gere de novo com internet.` : '', pdfs ? `${pdfs} anexo(s) em PDF não aparecem no relatório; abra pelo registro.` : ''].filter(Boolean).join(' '), 8000);
    };
  });
}
/* pre: vem da confirmação da visita com DDS { visita, data, emps, anexos }; ao fechar, volta para a tela em que a pessoa estava */
function ddsForm(r, pre) {
  if (!r && S.versaoServ && S.versaoServ < 35) return toast('Para registrar, atualize antes o servidor (Código.gs, versão 35).', 6000);
  const d = r ? r.dados : Object.assign({ data: hoje(), tema: '', tipo: 'DDS' }, pre ? { data: pre.data, anexos: pre.anexos, tema: pre.tema || '', tipo: pre.tipo || 'DDS' } : {}), volta = () => pre ? VIEW && VIEW() : ddsLista(), pode = r ? podeEditar(r) : perm().lancar, dis = pode ? '' : 'disabled', emp0 = r ? r.empresa : pre ? pre.emps[0] : S.empresaId, varias = !!pre && pre.emps.length > 1;
  const temas = [...new Set(S.registros.filter(x => x.modulo === 'dds' && !x.excluido).map(x => x.dados.tema))].sort((a, b) => a.localeCompare(b, 'pt-BR')).slice(0, 200);
  const bloco = (k, t) => `<div class="f" style="margin-top:14px"><label>${t}</label><div id="dA_${k}"></div>${pode ? `<div class="cbtns" style="margin-top:6px"><label class="btn sm"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-da="${k}" hidden></label><label class="btn sm"><em class="i i-clipe"></em> Anexar imagem ou PDF<input type="file" accept="image/*,.pdf,application/pdf" multiple data-da="${k}" hidden></label></div>` : ''}</div>`;
  dialogo(`<h3 style="margin-top:0">${r ? ddsTipo(r) : 'Registrar DDS ou campanha'}</h3>${pre && pre.visita ? '<p>Você marcou DDS na visita. Confira os dados e escreva o tema.</p>' : ''}${varias ? `<div class="f" style="margin-bottom:14px"><label for="dE">Empresa *</label><select id="dE">${pre.emps.map(x => `<option value="${esc(x)}">${esc(nomeEmp(empresa(x)))}</option>`).join('')}</select></div>` : `<p class="hint">${esc(nomeEmp(empresa(emp0)))}${r ? ` · registrado por ${esc(nomeUsr(r.criadoPorId))}` : ''}</p>`}
   <div class="f"><label>Tipo *</label><div class="opts">${['DDS', 'Campanha'].map(t => `<label><input type="radio" name="dP" value="${t}" ${(d.tipo || 'DDS') === t ? 'checked' : ''} ${dis}>${t}</label>`).join('')}</div></div>
   <div class="in2" style="margin-top:14px"><div class="f"><label for="dD">Data em que foi realizado *</label><input type="date" id="dD" max="${hoje()}" value="${esc(d.data)}" ${dis}></div>
   <div class="f"><label for="dT">Tema *</label><input id="dT" maxlength="150" list="dTl" autocomplete="off" value="${esc(d.tema)}" placeholder="Ex.: Uso correto do cinto de segurança" ${dis}><datalist id="dTl">${temas.map(t => `<option value="${esc(t)}">`).join('')}</datalist></div></div>
   ${bloco('foto', 'Fotos (opcional)')}${bloco('lista', 'Lista de presença (opcional)')}${pode ? '<p class="hint" style="margin-bottom:0">A foto e a lista de presença são opcionais.</p>' : ''}
   <div class="dlgbar">${r && perm().excluir ? '<button class="dan" id="dX">Excluir</button><div style="flex:1"></div>' : ''}<button id="dF">${pre && pre.visita ? 'Registrar depois' : pode ? 'Cancelar' : 'Fechar'}</button>${pode ? '<button class="pri" id="dS">Salvar</button>' : ''}</div>`, fim => {
    let anx = (d.anexos || []).slice();
    const mostra = () => ['foto', 'lista'].forEach(k => { const l = anx.filter(a => a.k === k), cx = $('#dA_' + k); cx.innerHTML = l.length ? anexosVis({ anexos: l }, pode) : pode ? '' : '<span class="hint">Sem arquivo.</span>';
      cx.querySelectorAll('[data-at]').forEach(b => b.onclick = () => { anx = anx.filter(a => a !== l[+b.dataset.at]); mostra(); }); cx.querySelectorAll('[data-av=""]').forEach(b => b.disabled = true); }); mostra();
    $$('[data-da]').forEach(el => el.onchange = async () => { const fs = [...el.files], k = el.dataset.da; el.value = '';
      for (const f of fs) { if (anx.length >= 10) { toast('São até 10 arquivos por registro.', 4000); break; } const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
        if (pdf && f.size > 10e6) { toast(`${f.name}: o PDF precisa ter até 10 MB.`, 5000); continue; } busy(true, 'Preparando arquivo…');
        try { const b64 = pdf ? await lerB64(f) : await prepararFoto(f); if (pdf && !b64.startsWith('JVBER')) throw Error(`${f.name} não é um PDF válido.`);
          let i = 1; const nm = () => `${k === 'foto' ? 'Foto' : 'Lista de presença'} ${i}.jpg`; while (anx.some(a => a.nome === nm())) i++;
          anx.push({ k, chave: '', nome: pdf ? f.name.slice(0, 90) : nm(), mime: pdf ? 'application/pdf' : 'image/jpeg', _b64: b64 }); } catch (e) { toast(e.message || 'Não foi possível ler o arquivo.', 5000); } finally { busy(false); } }
      mostra(); });
    $('#dF').onclick = () => { fim(); if (pre && pre.visita) toast('DDS ainda não registrado. Para registrar depois, abra a empresa e toque em DDS/Campanha.', 6000); };
    if ($('#dX')) $('#dX').onclick = async () => { fim(); if (!(await confirma('Excluir este registro?', 'Excluir'))) return; await excluirRegistro(r); toast('Registro excluído'); ddsLista(); };
    if ($('#dS')) $('#dS').onclick = async () => {
      const emp = varias ? $('#dE').value : emp0, tipo = $('input[name=dP]:checked').value, data = $('#dD').value, tema = $('#dT').value.trim().replace(/\s+/g, ' ');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return toast('Informe a data em que foi realizado.'); if (data > hoje()) return toast('A data não pode ser depois de hoje.');
      if (!tema) return toast('Escreva o tema.'); if (!anx.length && S.versaoServ < 36) return toast('Para salvar sem anexo, atualize antes o servidor (Código.gs, versão 36).', 6000);   // o servidor 35 recusa registro sem anexo
      $('#dS').disabled = true;
      try {
        const anexos = []; for (const a of anx) anexos.push(a._b64 ? { k: a.k, chave: await guardarMidia(a._b64, a.mime, 'dds:' + emp, `${tipo} ${data} - ${a.nome}`), nome: a.nome, mime: a.mime, por: S.user.nome, em: hoje() } : a);
        await salvarRegistro('dds', r && r.id, data, Object.assign({ tipo, data, tema, anexos }, (v => v ? { visita: v } : {})(pre ? pre.visita : d.visita), (c => c && tipo === 'Campanha' ? { campanha: c } : {})(pre ? pre.campanha : d.campanha)), emp);
      } catch (e) { if ($('#dS')) $('#dS').disabled = false; return toast('Não foi possível salvar. Tente de novo.', 5000); }
      fim(); toast(navigator.onLine ? tipo === 'DDS' ? 'DDS salvo' : 'Campanha salva' : 'Salvo no aparelho. Será enviado quando houver internet.'); volta();
    };
  });
}

/* ===================== CRONOGRAMA DE CAMPANHAS =====================
   Montado uma vez em Treinamentos (administrador e secretária) e válido para várias empresas. Registro geral, módulo "campanha":
   { tema, ini, fim, obs, empresas: [ids], anexos: [material de divulgação] }. A empresa conta como feita quando existe um registro de
   DDS/Campanha dela ligado à campanha (dados.campanha) ou, sem ligação, uma campanha com o mesmo tema no mesmo ano. */
const CAMP_SUG = [
  [1, 'Janeiro Branco', 'Saúde mental e emocional', 1], [1, 'Janeiro Roxo', 'Combate à hanseníase'],
  [2, 'Fevereiro Roxo', 'Lúpus, fibromialgia e Alzheimer', 1], [2, 'Fevereiro Laranja', 'Combate à leucemia'],
  [3, 'Março Azul-Marinho', 'Prevenção do câncer colorretal', 1], [3, 'Março Lilás', 'Prevenção do câncer do colo do útero'],
  [4, 'Abril Verde', 'Segurança e saúde no trabalho', 1], [4, 'Abril Azul', 'Conscientização sobre o autismo'],
  [5, 'Maio Amarelo', 'Segurança no trânsito', 1],
  [6, 'Junho Vermelho', 'Doação de sangue', 1],
  [7, 'Julho Amarelo', 'Prevenção das hepatites virais', 1], [7, 'Julho Verde', 'Prevenção do câncer de cabeça e pescoço'],
  [8, 'Agosto Lilás', 'Enfrentamento à violência contra a mulher', 1], [8, 'Agosto Dourado', 'Incentivo à amamentação'],
  [9, 'Setembro Amarelo', 'Valorização da vida', 1], [9, 'Setembro Verde', 'Doação de órgãos'],
  [10, 'Outubro Rosa', 'Prevenção do câncer de mama', 1],
  [11, 'Novembro Azul', 'Saúde do homem e prevenção do câncer de próstata', 1],
  [12, 'Dezembro Vermelho', 'Prevenção do HIV e da aids', 1], [12, 'Dezembro Laranja', 'Prevenção do câncer de pele']];
const campanhas = () => S.registros.filter(r => r.modulo === 'campanha' && !r.excluido).sort((a, b) => a.dados.ini.localeCompare(b.dados.ini) || a.dados.tema.localeCompare(b.dados.tema, 'pt-BR'));
const temaIgual = (a, b) => norm(a).replace(/\s+/g, ' ').trim() === norm(b).replace(/\s+/g, ' ').trim();
const campFeita = (r, emp) => S.registros.filter(x => x.modulo === 'dds' && !x.excluido && ddsVale(x) && x.empresa === emp && ddsTipo(x) === 'Campanha' && (x.dados.campanha === r.id || (!x.dados.campanha && temaIgual(x.dados.tema, r.dados.tema) && x.dados.data.slice(0, 4) === r.dados.ini.slice(0, 4)))).sort((a, b) => a.dados.data.localeCompare(b.dados.data))[0];
const campDesc = (r, emp) => S.registros.find(x => x.modulo === 'dds' && !x.excluido && x.empresa === emp && x.dados.campanha === r.id && x.dados.desc === true);
const campSit = (r, emp) => { const f = campFeita(r, emp), h = hoje(); return f ? ['s-ok', 'Feita em ' + fmtD(f.dados.data), 'ok', f] : campDesc(r, emp) ? ['s-na', 'Desconsiderada', 'desc'] : r.dados.fim < h ? ['s-nc', 'Atrasada', 'atr'] : r.dados.ini <= h ? ['s-ab', 'Fazer até ' + fmtD(r.dados.fim).slice(0, 5), 'and'] : ['s-na', 'A partir de ' + fmtD(r.dados.ini).slice(0, 5), 'fut']; };
const perCamp = d => d.ini === d.fim ? fmtD(d.ini) : `${fmtD(d.ini).slice(0, 5)} a ${fmtD(d.fim)}`;
const campEmps = r => (r.dados.empresas || []).filter(empresa), campVelho = () => { if (!(S.versaoServ && S.versaoServ < 37)) return false; toast('Para usar o cronograma de campanhas, atualize antes o servidor (Código.gs, versão 37).', 6000); return true; };
let CPV = { ano: '', emp: '' };
/* lista de empresas para marcar: busca, marcar todas (as de contrato suspenso ficam de fora) */
const htmlEmps = () => '<div class="toolbar" style="margin:0 0 8px"><input id="ceQ" placeholder="Buscar empresa…" aria-label="Buscar empresa"><button type="button" class="sm" id="ceT">Marcar todas</button><button type="button" class="sm" id="ceN">Limpar</button></div><p class="hint" id="ceC" style="margin:0 0 6px"></p><div id="ceL" style="max-height:300px;overflow:auto;border:1px solid var(--bd);border-radius:12px;padding:4px 12px"></div>';
function ligaEmps(sel, pode, extra, mudou) {
  const lin = () => { const q = norm($('#ceQ').value).trim(), l = S.empresas.filter(e => (pode || sel.has(e.id)) && (!q || norm([e.fantasia, e.razao, e.cidade, e.codigo].join(' ')).includes(q)));
    $('#ceC').textContent = `${sel.size} ${sel.size === 1 ? 'empresa marcada' : 'empresas marcadas'}`;
    $('#ceL').innerHTML = l.map(e => `<label style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--bd)"><input type="checkbox" style="width:20px;height:20px;flex:none;margin:0" data-ce="${esc(e.id)}" ${sel.has(e.id) ? 'checked' : ''} ${pode ? '' : 'disabled'}><span style="flex:1">${esc(nomeEmp(e))}${e.contrato === 'Suspenso' ? ' <small class="hint">contrato suspenso</small>' : ''}</span>${extra && sel.has(e.id) ? extra(e.id) : ''}</label>`).join('') || '<p class="hint">Nenhuma empresa encontrada.</p>';
    $$('[data-ce]').forEach(c => c.onchange = () => { c.checked ? sel.add(c.dataset.ce) : sel.delete(c.dataset.ce); $('#ceC').textContent = `${sel.size} ${sel.size === 1 ? 'empresa marcada' : 'empresas marcadas'}`; mudou && mudou(); }); };
  $('#ceQ').oninput = e => { e.stopPropagation(); lin(); }; $('#ceT').hidden = $('#ceN').hidden = !pode;
  $('#ceT').onclick = () => { const q = norm($('#ceQ').value).trim(); S.empresas.filter(e => e.contrato !== 'Suspenso' && (!q || norm([e.fantasia, e.razao, e.cidade, e.codigo].join(' ')).includes(q))).forEach(e => sel.add(e.id)); lin(); mudou && mudou(); }; $('#ceN').onclick = () => { sel.clear(); lin(); mudou && mudou(); }; lin();
}
function trCamp() {
  const h = hoje(); CPV.ano = CPV.ano || h.slice(0, 4); if (CPV.emp && !empresa(CPV.emp)) CPV.emp = '';
  const todas = campanhas(), anos = [...new Set([h.slice(0, 4), String(+h.slice(0, 4) + 1), CPV.ano, ...todas.map(r => r.dados.ini.slice(0, 4))])].sort(), l = todas.filter(r => r.dados.ini.slice(0, 4) === CPV.ano && (!CPV.emp || campEmps(r).includes(CPV.emp)));
  const usadas = [...new Set(todas.flatMap(campEmps))].map(empresa).sort((a, b) => nomeEmp(a).localeCompare(nomeEmp(b), 'pt-BR'));
  const meses = [...new Set(l.map(r => r.dados.ini.slice(0, 7)))];
  $('#trC').innerHTML = `<p class="hint">Monte a campanha uma vez e marque as empresas. Ela aparece em cada uma, em DDS/Campanha, com o material para a técnica.</p>
   <div class="toolbar"><select id="cpA" aria-label="Ano" style="flex:0 0 110px;min-width:0">${anos.map(a => `<option ${a === CPV.ano ? 'selected' : ''}>${a}</option>`).join('')}</select><select id="cpE" aria-label="Empresa"><option value="">Todas as empresas</option>${usadas.map(e => `<option value="${esc(e.id)}" ${CPV.emp === e.id ? 'selected' : ''}>${esc(nomeEmp(e))}</option>`).join('')}</select>${l.length ? '<button id="cpP"><em class="i i-doc"></em> Gerar PDF</button>' : ''}${edTr() ? '<button id="cpS">Usar sugestões do ano</button><button class="pri" id="cpN">+ Nova campanha</button>' : ''}</div>
   ${l.length ? meses.map(m => `<div class="grp">${mesExt(m)}</div>` + l.filter(r => r.dados.ini.slice(0, 7) === m).map(r => { const es = CPV.emp ? [CPV.emp] : campEmps(r), st = es.map(e => campSit(r, e)), ok = st.filter(x => x[2] === 'ok').length, des = st.filter(x => x[2] === 'desc').length, atr = st.filter(x => x[2] === 'atr').length, mt = (r.dados.anexos || []).length;
      return `<button class="tile solto" data-cp="${esc(r.id)}"><div class="ic"><em class="i i-aviso"></em></div><div><b>${esc(r.dados.tema)}</b><span>${perCamp(r.dados)} · ${es.length} ${es.length === 1 ? 'empresa' : 'empresas'} · ${mt ? `${mt} ${mt === 1 ? 'material' : 'materiais'}` : 'sem material'}${r._pendente ? ' · aguardando envio' : ''}</span></div>${CPV.emp ? `<span class="tag ${st[0][0]}">${st[0][1]}</span>` : `<span class="tag ${es.length && ok + des === es.length ? 's-ok' : atr ? 's-nc' : r.dados.ini > h ? 's-na' : 's-ab'}">${ok} de ${es.length} feitas${des ? ` · ${des} ${des === 1 ? 'desconsiderada' : 'desconsideradas'}` : ''}${atr ? ` · ${atr} ${atr === 1 ? 'atrasada' : 'atrasadas'}` : ''}</span>`}${SETA}</button>`; }).join('')).join('') : `<div class="empty">Nenhuma campanha em ${esc(CPV.ano)}.${edTr() ? '<br><br>Toque em “Usar sugestões do ano” para começar com as campanhas dos meses por cor.' : ''}</div>`}`;
  $('#cpA').onchange = e => { CPV.ano = e.target.value; trCamp(); }; $('#cpE').onchange = e => { CPV.emp = e.target.value; trCamp(); };
  if ($('#cpP')) $('#cpP').onclick = () => pdfCamp(l); if ($('#cpN')) $('#cpN').onclick = () => campVelho() || campForm(); if ($('#cpS')) $('#cpS').onclick = () => campVelho() || campSugere();
  $$('[data-cp]').forEach(b => b.onclick = () => campForm(S.registros.find(r => r.id === b.dataset.cp)));
}
const voltaCamp = () => { TRV.emp = ''; trTela('', 'camp'); };
/* sugestões do ano: as campanhas dos meses por cor. As que já existem no ano não entram de novo */
function campSugere() {
  VIEW = null; SUJO = false; const ano = CPV.ano, tem = campanhas().filter(r => r.dados.ini.slice(0, 4) === ano), nm = x => `${x[1]}: ${x[2]}`, ja = x => tem.some(r => norm(r.dados.tema).startsWith(norm(x[1]))), sel = new Set(), mk = new Set(CAMP_SUG.map((x, i) => x[3] && !ja(x) && `${ano}-${String(x[0]).padStart(2, '0')}` >= hoje().slice(0, 7) ? i : -1).filter(i => i >= 0));
  $('#view').innerHTML = topo('Sugestões de campanhas para ' + ano) + `<div class="sec"><h2>1. Escolha as campanhas</h2><div style="padding:0 20px 14px"><p class="hint">Cada uma fica programada para o mês inteiro. Depois dá para mudar o nome, as datas e incluir o material.</p>${CAMP_SUG.map((x, i) => `<label style="display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--bd)"><input type="checkbox" style="width:20px;height:20px;flex:none;margin:0" data-sg="${i}" ${mk.has(i) ? 'checked' : ''} ${ja(x) ? 'disabled' : ''}><span><b>${x[1]}</b> · ${x[2]}${ja(x) ? ' <span class="tag s-ok">Já está no cronograma</span>' : ''}</span></label>`).join('')}</div></div>
   <div class="sec"><h2>2. Marque as empresas</h2><div style="padding:0 20px 16px">${htmlEmps()}</div></div>
   <div class="formbar"><div style="flex:1"></div><button type="button" id="bV">Voltar</button><button class="pri" id="sgO">Criar campanhas</button></div>`;
  ligaVolta(voltaCamp); $('#bV').onclick = () => sairTela(voltaCamp); ligaEmps(sel, true, null, () => { SUJO = true; });
  $('#sgO').onclick = async () => { const is = $$('[data-sg]:checked').map(c => +c.dataset.sg); if (!is.length) return toast('Escolha pelo menos uma campanha.'); if (!sel.size) return toast('Marque pelo menos uma empresa.'); $('#sgO').disabled = true;
    for (const i of is) { const x = CAMP_SUG[i], ini = `${ano}-${String(x[0]).padStart(2, '0')}-01`; await salvarRegistro('campanha', null, ini, { tema: nm(x), ini, fim: addDias(addMeses(ini, 1), -1), obs: '', empresas: [...sel], anexos: [] }, '*', true); }
    sincronizar(); SUJO = false; toast(`${is.length} ${is.length === 1 ? 'campanha criada' : 'campanhas criadas'} para ${sel.size} ${sel.size === 1 ? 'empresa' : 'empresas'}`, 4000); voltaCamp(); };
  window.scrollTo(0, 0);
}
const MIME_CAMP = Object.assign({ ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }, { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
function campForm(r) {
  VIEW = null; SUJO = false; const pode = edTr(), dis = pode ? '' : 'disabled', d = r ? r.dados : { tema: '', ini: '', fim: '', obs: '', empresas: [], anexos: [] }, sel = new Set((d.empresas || []).filter(empresa)), anx = (d.anexos || []).slice();
  $('#view').innerHTML = topo(r ? 'Campanha' : 'Nova campanha') + `<div class="sec"><h2>Campanha</h2><div class="in">
    <div class="f c12"><label for="cT">Tema *</label><input id="cT" maxlength="150" value="${esc(d.tema)}" placeholder="Ex.: Abril Verde: segurança e saúde no trabalho" ${dis}></div>
    <div class="f c6"><label for="cI">Início *</label><input type="date" id="cI" value="${esc(d.ini)}" ${dis}></div><div class="f c6"><label for="cF">Término *</label><input type="date" id="cF" value="${esc(d.fim)}" ${dis}></div>
    <div class="f c12"><label for="cO">Orientação para a técnica (opcional)</label><textarea id="cO" maxlength="2000" ${dis}>${esc(d.obs)}</textarea></div>
    <div class="f c12"><label>Material de divulgação (opcional)</label><div id="cM"></div>${pode ? '<div class="cbtns" style="margin-top:6px"><label class="btn sm"><em class="i i-clipe"></em> Anexar material<input type="file" id="cA" accept="image/jpeg,image/png,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx" multiple hidden></label></div><p class="hint" style="margin:6px 0 0">Imagem, PDF, PowerPoint, Word ou Excel, até 10 MB cada.</p>' : ''}</div></div></div>
   <div class="sec"><h2>Empresas</h2><div style="padding:0 20px 16px">${htmlEmps()}</div></div>
   <div class="formbar">${r && pode ? '<button type="button" class="dan" id="cX">Excluir</button>' : ''}<div style="flex:1"></div><button type="button" id="bV">Voltar</button>${pode ? '<button class="pri" id="cS">Salvar</button>' : ''}</div>`;
  const suja = () => { SUJO = true; }; ['#cT', '#cI', '#cF', '#cO'].forEach(x => $(x).oninput = suja); $('#cI').onchange = () => { if ($('#cI').value && (!$('#cF').value || $('#cF').value < $('#cI').value)) $('#cF').value = addDias(addMeses($('#cI').value.slice(0, 7) + '-01', 1), -1); };
  ligaVolta(voltaCamp); $('#bV').onclick = () => sairTela(voltaCamp); ligaEmps(sel, pode, r ? id => { const s = campSit(r, id); return `<span class="tag ${s[0]}">${s[1]}</span>`; } : null, suja);
  const mat = () => { $('#cM').innerHTML = anx.length ? anexosVis({ anexos: anx }, pode) : pode ? '' : '<span class="hint">Sem material.</span>'; $$('#cM [data-at]').forEach(b => b.onclick = () => { anx.splice(+b.dataset.at, 1); suja(); mat(); }); $$('#cM [data-av=""]').forEach(b => b.disabled = true); }; mat();
  if ($('#cA')) $('#cA').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) { const mime = MIME_CAMP[(f.name.split('.').pop() || '').toLowerCase()]; if (anx.length >= 10) { toast('São até 10 arquivos por campanha.', 4000); break; } if (!mime) { toast(`${f.name}: use imagem, PDF, PowerPoint, Word ou Excel.`, 5000); continue; } if (f.size > 10e6) { toast(`${f.name}: o arquivo precisa ter até 10 MB.`, 5000); continue; } busy(true, 'Preparando arquivo…'); try { anx.push({ chave: '', nome: f.name.slice(0, 90), mime, _b64: await lerB64(f) }); suja(); } catch (x) { } finally { busy(false); } } mat(); };
  if ($('#cS')) $('#cS').onclick = async () => { const tema = $('#cT').value.trim().replace(/\s+/g, ' '), ini = $('#cI').value, fim = $('#cF').value; if (!tema) return toast('Escreva o tema.'); if (!ini || !fim) return toast('Informe o início e o término.'); if (fim < ini) return toast('O término não pode ser antes do início.'); if (!sel.size) return toast('Marque pelo menos uma empresa.'); $('#cS').disabled = true;
    const id = r ? r.id : uid(), l = []; for (const a of anx) l.push(a._b64 ? { chave: await guardarMidia(a._b64, a.mime, 'campanha:' + id, a.nome), nome: a.nome, mime: a.mime, por: S.user.nome, em: hoje() } : a);
    await salvarRegistro('campanha', id, ini, { tema, ini, fim, obs: $('#cO').value.trim(), empresas: [...sel], anexos: l }, '*'); SUJO = false; CPV.ano = ini.slice(0, 4); toast(navigator.onLine ? 'Campanha salva' : 'Salva no aparelho. Será enviada quando houver internet.'); voltaCamp(); };
  if ($('#cX')) $('#cX').onclick = async () => { if (!(await confirma('Excluir esta campanha de todas as empresas? Os registros que as técnicas já fizeram continuam.', 'Excluir'))) return; await excluirRegistro(r); SUJO = false; toast('Campanha excluída'); voltaCamp(); };
  window.scrollTo(0, 0);
}
function pdfCamp(l) {
  const e = CPV.emp ? empresa(CPV.emp) : null, L = (s, c) => Math.ceil(String(s).length / c), res = r => { const es = campEmps(r), n = es.filter(x => campFeita(r, x)).length; const z = es.filter(x => campSit(r, x)[2] === 'desc').length; return `${n} de ${es.length} feitas${z ? `, ${z} ${z === 1 ? 'desconsiderada' : 'desconsideradas'}` : ''}`; }, emps = r => campEmps(r).map(x => nomeEmp(empresa(x))).sort((x, y) => x.localeCompare(y, 'pt-BR')).join(', ');
  const g = rpGrupos(l, r => 14 + 16 * Math.max(2, L(r.dados.tema, 40) + (r.dados.obs ? L(r.dados.obs, 48) : 0), e ? 1 : L(emps(r), 40)), 850, 900);
  pdfRel(CSS_ESQ + rpFolhas(e || { fantasia: 'Todas as empresas', razao: 'Romseg · Segurança e Saúde do Trabalho' }, 'Cronograma de campanhas', g.map((p, i) => ['Cronograma de campanhas ' + CPV.ano, i ? 'Continuação' : `${l.length} ${l.length === 1 ? 'campanha' : 'campanhas'}`, `<table class="rpTb rpEs"><tr><th style="width:92px">Mês</th><th>Campanha</th><th style="width:130px">Período</th>${e ? '<th style="width:140px">Situação</th>' : '<th style="width:230px">Empresas</th>'}</tr>${p.map(r => `<tr><td><b>${RP_M[+r.dados.ini.slice(5, 7) - 1]}</b></td><td><b>${esc(r.dados.tema)}</b>${r.dados.obs ? `<br><span style="color:#5a6963">${esc(r.dados.obs)}</span>` : ''}</td><td>${perCamp(r.dados)}</td><td>${e ? esc(campSit(r, e.id)[1]) : `${esc(emps(r))}<br><span style="color:#5a6963">${res(r)}</span>`}</td></tr>`).join('')}</table>`])), `Cronograma_de_campanhas_${CPV.ano}${e ? '_' + nomeEmp(e).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) : ''}.pdf`);
}
/* na empresa: campanhas programadas que ainda não foram feitas (as que começam em até 30 dias, em andamento e atrasadas) */
const campPend = (emp, dias) => campanhas().filter(r => campEmps(r).includes(emp) && r.dados.ini <= addDias(hoje(), dias)).map(r => ({ r, s: campSit(r, emp) })).filter(x => x.s[2] !== 'ok' && x.s[2] !== 'desc');
const registraCamp = (r, emp) => ddsForm(null, { campanha: r.id, tema: r.dados.tema, tipo: 'Campanha', data: hoje(), emps: [emp], anexos: [] });
/* campanha atrasada: foi feita (abre o registro) ou não vai ser feita nesta empresa (pede o motivo) */
function campResolve(r, emp, volta) {
  const ja = S.registros.find(x => x.modulo === 'dds' && !x.excluido && x.empresa === emp && x.dados.campanha === r.id && 'desc' in x.dados && podeEditar(x));
  dialogo(`<h3 style="margin-top:0">${esc(r.dados.tema)}</h3><p class="hint">${esc(nomeEmp(empresa(emp)))} · programada para ${perCamp(r.dados)}</p><p>Esta campanha foi realizada?</p>
   <div class="cbtns"><button class="pri" id="kR">Sim, foi realizada</button><button id="kD">Desconsiderar a programação</button></div><p class="hint">Se foi realizada, informe a data no registro. Foto e lista são opcionais.</p>
   <div id="kM" hidden><div class="f"><label for="kT">Por que não vai ser feita? *</label><textarea id="kT" maxlength="300" placeholder="Ex.: a empresa pediu para deixar para o próximo ano"></textarea></div><p class="hint">Vale só para esta empresa. Nas outras, a campanha continua programada.</p></div>
   <div class="dlgbar"><button id="kF">Fechar</button><button class="pri" id="kO" hidden>Confirmar</button></div>`, fim => {
    $('#kF').onclick = () => fim(); $('#kR').onclick = () => { fim(); registraCamp(r, emp); };
    $('#kD').onclick = () => { $('#kM').hidden = $('#kO').hidden = false; $('#kT').focus(); };
    $('#kO').onclick = async () => { const m = $('#kT').value.trim(); if (!m) return toast('Escreva o motivo.'); $('#kO').disabled = true;
      await salvarRegistro('dds', ja && ja.id, hoje(), { tipo: 'Campanha', data: hoje(), tema: r.dados.tema, anexos: [], campanha: r.id, desc: true, motivo: m }, emp); fim(); toast('Programação desconsiderada nesta empresa'); volta(); };
  });
}
/* na empresa: as desconsideradas, com o motivo. Quem desconsiderou, ou o administrador, pode voltar atrás */
const htmlCampDesc = emp => (l => l.length ? `<details class="sec"><summary style="padding:16px 20px;cursor:pointer"><b>Campanhas desconsideradas · ${l.length}</b></summary><div style="padding:0 20px 12px">${l.map(x => `<div class="hoje"><div><b>${esc(x.dados.tema)}</b><br><span class="hint">${esc(x.dados.motivo)}<br>${esc(nomeUsr(x.criadoPorId))} em ${fmtD(x.dados.data)}</span></div><div>${podeEditar(x) ? `<button class="sm" data-cz="${esc(x.id)}">Voltar a programar</button>` : ''}</div></div>`).join('')}</div></details>` : '')(S.registros.filter(x => x.modulo === 'dds' && !x.excluido && x.empresa === emp && x.dados.desc === true && campanhas().some(c => c.id === x.dados.campanha)).sort((a, b) => b.dados.data.localeCompare(a.dados.data)));
const htmlCampEmp = emp => (l => l.length ? `<div class="sec"><h2>Campanhas programadas</h2><div style="padding:0 20px 12px">${l.map(({ r, s }) => `<div class="hoje"><div><b>${esc(r.dados.tema)}</b> <span class="tag ${s[0]}">${s[1]}</span><br><span class="hint">${perCamp(r.dados)}</span>${r.dados.obs ? `<div style="white-space:pre-wrap;margin-top:4px">${esc(r.dados.obs)}</div>` : ''}${(r.dados.anexos || []).length ? `<div style="margin-top:6px"><span class="hint">Material de divulgação</span>${anexosVis(r.dados)}</div>` : ''}</div><div>${perm().lancar ? `<button class="sm pri" data-cr="${esc(r.id)}">Registrar</button>${s[2] === 'atr' ? ` <button class="sm" data-cq="${esc(r.id)}">Desconsiderar</button>` : ''}` : ''}</div></div>`).join('')}</div></div>` : '')(campPend(emp, 30));

/* ===================== PLANO DE AÇÃO INTEGRADO ===================== */
const ST_PLANO = ['Aberta', 'Em andamento', 'Concluída'];
let PF = 'abertas', PQ = '';
const FILTRO_PLANO = { abertas: 'Não concluídas', atrasadas: 'Atrasadas', concluidas: 'Concluídas', todas: 'Todas' };
/* Plano integrado = ações lançadas direto + ações do plano de cada RIO (e, depois, dos outros módulos) */
const ST_DE_RIO = s => s === 'Pendente' || !s ? 'Aberta' : s, ST_PARA_RIO = s => s === 'Aberta' ? 'Pendente' : s;
function acoesIntegradas(emp = S.empresaId) {
  const regsDe = mod => S.registros.filter(r => r.empresa === emp && r.modulo === mod && !r.excluido);
  const out = regsDe('plano').map(r => ({ r, a: r.dados, tipo: 'plano', feita: r.dados.conclusao || '' }));
  regsDe('rio').forEach(r => (r.dados.plano || []).forEach((p, i) => {
    if (!p.acao) return;
    out.push({ r, i, tipo: 'rio', feita: p.feitaEm || '', a: { acao: p.acao, origem: 'RIO ' + numStr(r.dados), responsavel: p.resp, prazo: p.termino, status: ST_DE_RIO(p.status) } });
  }));
  regsDe('auditoria').forEach(r => (r.dados.itens || []).forEach((p, i) => {
    if (!p.acao) return;
    out.push({ r, i, tipo: 'auditoria', feita: p.feitaEm || '', a: { acao: p.acao, origem: 'Olhar Seguro ' + fmtD(r.dados.data) + ' – ocorrência ' + (i + 1), responsavel: p.resp, prazo: p.prazo, status: p.status || 'Aberta' } });
  }));
  regsDe('comportamental').forEach(r => (r.dados.itens || []).forEach((p, i) => {
    if (!p.acao || p.resolvido !== 'Não') return;
    out.push({ r, i, tipo: 'comportamental', feita: p.feitaEm || '', a: { acao: p.acao, origem: 'Auditoria comportamental ' + fmtD(r.dados.data) + ' – ' + r.dados.setor, responsavel: p.resp, prazo: p.prazo, status: p.status || 'Aberta' } });
  }));
  regsDe('extintor').forEach(r => (r.dados.itens || []).forEach((p, i) => {
    if (!p.acao || p.resolvido !== 'Não') return;
    out.push({ r, i, tipo: 'extintor', feita: p.feitaEm || '', a: { acao: p.acao, origem: `Inspeção de ${fmtD(p.data)} – ${extNome(p)} (${p.local})`, responsavel: p.resp, prazo: p.prazo, status: p.status || 'Aberta' } });
  }));
  regsDe('cipa').filter(r => r.dados.tipo === 'reuniao').forEach(r => (r.dados.deliberacoes || []).forEach((p, i) => {
    if (!p.acao) return;
    out.push({ r, i, tipo: 'cipa', feita: p.feitaEm || '', a: { acao: p.acao, origem: 'CIPA – reunião ' + fmtD(r.dados.data), responsavel: p.resp, prazo: p.prazo, status: ST_DE_RIO(p.status) } });
  }));
  return out;
}
/* usuário da equipe com o nome posto como responsável; nome de fora da equipe não gera pendência */
const respEquipe = nome => nome ? S.usuarios.find(u => u.ativo === 'Sim' && u.perfil !== 'Cliente' && mesmoNome(u.nome, nome)) : null;
/* o responsável muda a situação da própria ação mesmo sem ter criado o registro (regra soMinhasAcoes_ no servidor, versão 21) */
const minhaAcao = nome => !ehCliente() && perm().lancar && mesmoNome(nome, S.user.nome) && !(S.versaoServ && S.versaoServ < 21);
function abreAcao(id, i, volta) {
  const r = S.registros.find(x => x.id === id); if (!r) return;
  if (r.modulo === 'comportamental') { const x = acoesIntegradas(r.empresa).find(y => y.r.id === id && y.i === +i); return x ? acaoPend(x, volta || plano) : compForm(id); }
  if (r.modulo === 'extintor') { const x = acoesIntegradas(r.empresa).find(y => y.r.id === id && y.i === +i); return x ? acaoPend(x, volta || plano) : extLista(); }
  if (!podeEditar(r)) {   // responsável que não criou o registro: abre só a situação da ação dele
    const mi = acoesIntegradas(r.empresa).filter(x => x.r.id === id && minhaAcao(x.a.responsavel)), semI = i === '' || i === undefined, x = mi.find(y => y.tipo === 'plano' || (!semI && y.i === +i)) || (semI && mi[0]);
    if (x) return acaoPend(x, volta || plano);
  }
  if (r.modulo === 'cipa') return carregaProc(r.dados.proc).then(pp => { PROC = pp; reuniaoForm(r.id); });
  r.modulo === 'rio' ? acaoRio(r, +i) : r.modulo === 'auditoria' ? acaoAud(r, +i) : planoForm(r, volta);
}
/* relatório do plano de ação da empresa aberta, com o que estiver filtrado na tela: PDF ou impressão */
const evidDe = x => x.r.modulo === 'plano' ? x.r.dados.anexos || [] : [];
/* miniaturas das fotos de evidência, para o PDF e a impressão */
async function fotosPlano(l) { const ks = l.flatMap(evidDe).filter(a => !/pdf/.test(a.mime)).map(a => a.chave), f = {}; if (!ks.length) return f; busy(true, 'Abrindo fotos…'); try { for (let i = 0; i < ks.length; i += 4) { const p = ks.slice(i, i + 4), m = await obterMidias(p); for (const k of p) if (m[k]) f[k] = await fotoRel(m[k], 520); } } catch (e) { } finally { busy(false); } return f; }
function montaPlano(l, f = {}) {
  const e = empresa(S.empresaId) || {}, li = (a, b) => `<div><small>${a}</small><b>${b}</b></div>`, sit = a => atrasada(a) ? 'Atrasada' : a.status || 'Aberta', q = s => l.filter(x => sit(x.a) === s).length, cor = { 'Atrasada': 'NC', 'Concluída': 'C', 'Aberta': 'AV' };
  return `<div class="insp">${CSS_INSP}<style>.insp .ivt{page-break-inside:auto}.insp .ivt td{vertical-align:top}.insp .ivt tr{page-break-inside:avoid}</style><div class="ih"><img src="img/logo-doc.png"><div style="flex:1"><div class="ik">Romseg · Segurança e Saúde do Trabalho</div><h1>Plano de ação integrado</h1></div></div>
   <div class="igrid"><div style="flex:2"><small>Empresa</small><b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `<div style="font-size:8pt;color:#5d6b66">CNPJ ${esc(e.cnpj)}</div>` : ''}</div>${li('Situação em', fmtD(hoje()))}${li('Ações incluídas', FILTRO_PLANO[PF])}${PQ.trim() ? li('Busca', esc(PQ.trim())) : ''}</div>
   <div class="igrid">${li('Ações', l.length)}${li('Abertas', q('Aberta'))}${li('Em andamento', q('Em andamento'))}${li('Atrasadas', q('Atrasada'))}${li('Concluídas', q('Concluída'))}</div>
   <table class="ivt"><tr><th style="width:4%">Nº</th><th>Ação</th><th style="width:21%">Origem</th><th style="width:15%">Responsável</th><th style="width:9%">Prazo</th><th style="width:9%">Concluída</th><th style="width:11%">Situação</th></tr>
   ${l.map((x, i) => { const a = x.a, s = sit(a); return `<tr><td>${String(i + 1).padStart(2, '0')}</td><td><b>${esc(a.acao)}</b>${a.obs ? `<div style="color:#5d6b66;font-size:8pt">${esc(a.obs).replace(/\n/g, '<br>')}</div>` : ''}${(ev => ev.length ? `<div style="color:#5d6b66;font-size:8pt;margin-top:4px">Evidências:${ev.filter(y => !f[y.chave]).map(y => ' ' + esc(y.nome)).join(';')}</div><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">${ev.filter(y => f[y.chave]).map(y => `<img src="${f[y.chave]}" alt="" style="max-width:170px;max-height:115px;border-radius:4px">`).join('')}</div>` : '')(evidDe(x))}</td><td>${esc(a.origem) || '—'}</td><td>${esc(a.responsavel) || '—'}</td><td style="white-space:nowrap">${fmtD(a.prazo) || '—'}</td><td style="white-space:nowrap">${s === 'Concluída' && fmtD(x.feita) || '—'}</td><td><span class="ich ${cor[s] || ''}">${esc(s)}</span></td></tr>`; }).join('')}</table>
   <div class="irod">Emitido em ${fmtD(hoje())} por ${esc(S.user.nome)} · Portal ROMSEG</div></div>`;
}
function plano() {
  VIEW = plano; SUJO = false; modAt('plano');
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
    ${lista.length ? '<button id="plI"><em class="i i-print"></em> Imprimir</button><button id="plP"><em class="i i-doc"></em> Gerar PDF</button>' : ''}${perm().lancar ? '<button class="pri" id="bNova">+ Nova ação</button>' : ''}
   </div>
   ${lista.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Ação</th><th class="hide-m">Origem</th><th class="hide-m">Responsável</th><th>Prazo</th><th>Situação</th></tr></thead><tbody>
    ${lista.map(x => { const a = x.a, r = x.r; return `<tr class="cl" data-id="${esc(r.id)}" data-i="${['rio', 'auditoria', 'comportamental', 'extintor'].includes(x.tipo) ? x.i : ''}"><td>${esc(a.acao)}${r._pendente ? ' <span class="tag s-na" title="Ainda não enviada ao servidor"><em class="i i-relogio"></em></span>' : ''}${(evidDe(x)).length ? `<br><span class="hint"><em class="i i-clipe" style="width:14px;height:14px"></em> ${evidDe(x).length === 1 ? '1 evidência' : evidDe(x).length + ' evidências'}</span>` : ''}</td><td class="hide-m">${esc(a.origem) || '—'}</td><td class="hide-m">${esc(a.responsavel) || '—'}</td>
     <td class="${atrasada(a) ? 'late' : ''}" style="white-space:nowrap">${fmtD(a.prazo) || '—'}</td><td><span class="tag ${tag(a)}">${atrasada(a) ? 'Atrasada' : esc(a.status)}</span></td></tr>`; }).join('')}
   </tbody></table></div>` : `<div class="empty">${todas.length ? 'Nenhuma ação neste filtro.' : 'Nenhuma ação cadastrada para esta empresa.'}</div>`}`;
  ligaVolta();
  $('#fP').onchange = e => { PF = e.target.value; plano(); };
  $('#q').oninput = e => { PQ = e.target.value; const p = e.target.selectionStart; plano(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  if ($('#bNova')) $('#bNova').onclick = () => planoForm();
  if ($('#plP')) { $('#plP').onclick = async () => pdfHtml(montaPlano(lista, await fotosPlano(lista)), 'Plano_de_acao_' + nomeEmp(empresa(S.empresaId)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 40) + '_' + hoje() + '.pdf', true); $('#plI').onclick = async () => imprimir('<style>@page{size:A4 landscape}</style>' + montaPlano(lista, await fotosPlano(lista))); }
  $$('tr[data-id]').forEach(tr => tr.onclick = () => abreAcao(tr.dataset.id, tr.dataset.i));
  window.scrollTo(0, 0);
}
/* Situação de uma ação, seja qual for a origem: aberta pelas pendências ou por quem é o responsável */
function acaoPend(x, volta) {
  const { r, a } = x, pode = podeEditar(r) || minhaAcao(a.responsavel) || (['comportamental', 'extintor'].includes(r.modulo) && perm().lancar);
  dialogo(`<h3 style="margin-top:0">Ação</h3><p class="hint" style="margin-bottom:4px">${esc(nomeEmp(empresa(r.empresa)))} · ${esc(fonteAc(x))}</p><p style="margin-top:0"><b>${esc(a.acao)}</b></p>
   <p class="hint">Responsável: ${esc(a.responsavel) || '—'} · Prazo: ${fmtD(a.prazo) || 'sem prazo'} · Pedida por ${esc(nomeUsr(r.criadoPorId))}</p>
   <div class="f"><label>Situação</label><select id="aSt" ${pode ? '' : 'disabled'}>${ST_PLANO.map(t => `<option ${(a.status || 'Aberta') === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
   ${r.modulo === 'plano' ? htmlEvid(pode, 'margin-top:14px') : ''}
   <div class="dlgbar"><button id="aF">Fechar</button><button id="aR">Abrir a origem</button>${pode ? '<button id="aS">Salvar</button>' + (a.status === 'Concluída' ? '' : '<button class="pri" id="aC">Concluir</button>') : ''}</div>`, fim => {
    const evid = r.modulo === 'plano' ? ligaEvid(r.dados.anexos, pode, !podeEditar(r)) : null; let indo = false;
    const grava = async st => {
      if (indo) return; indo = true;
      const n = S.registros.find(y => y.id === r.id), d = JSON.parse(JSON.stringify(n.dados));
      if (r.modulo === 'plano') { d.status = st; d.conclusao = st === 'Concluída' ? d.conclusao || hoje() : ''; const l = await evid(r.empresa); if (l.length || d.anexos) d.anexos = l; }
      else { const p = (d[LISTA_ACOES[r.modulo]] || [])[x.i]; if (!p || p.acao !== a.acao) { fim(); toast('Este registro mudou. Abra a ação de novo.', 5000); return volta(); } p.status = ['auditoria', 'comportamental', 'extintor'].includes(r.modulo) ? st : ST_PARA_RIO(st); }
      fim(); await salvarRegistro(r.modulo, r.id, n.data, d); toast(st === 'Concluída' ? 'Ação concluída' : 'Situação atualizada'); volta();
    };
    $('#aF').onclick = () => fim();
    $('#aR').onclick = async () => { fim(); if (S.empresaId !== r.empresa) await escolher(r.empresa, true); r.modulo === 'cipa' ? carregaProc(r.dados.proc).then(pp => { PROC = pp; reuniaoForm(r.id); }) : r.modulo === 'rio' ? rioForm(r.id) : r.modulo === 'auditoria' ? audForm(r.id) : r.modulo === 'comportamental' ? compForm(r.id) : r.modulo === 'extintor' ? extInsp(r.dados.itens[x.i].eq, r.id, r.dados.itens[x.i].id) : planoForm(r, volta); };
    if ($('#aS')) $('#aS').onclick = () => grava($('#aSt').value); if ($('#aC')) $('#aC').onclick = () => grava('Concluída');
  });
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
      await salvarRegistro('rio', r.id, r.data, d); fim(); toast('Situação atualizada'); [home, rioLista].includes(VIEW) ? VIEW() : plano();
    };
  });
}
/* Ação que veio de uma auditoria: a situação muda aqui e no relatório da auditoria */
function acaoAud(r, i) {
  const p = r.dados.itens[i], pode = podeEditar(r);
  dialogo(`<h3 style="margin-top:0">Olhar Seguro de ${fmtD(r.dados.data)} – ocorrência ${i + 1}</h3><p class="hint" style="margin-bottom:4px">${esc(p.local)}</p><p style="margin-top:0">${esc(p.desc)}</p><p><b>Ação:</b> ${esc(p.acao)}</p>
   <p class="hint">Responsável: ${esc(p.resp) || '—'} · Prazo: ${fmtD(p.prazo) || '—'}</p>
   <div class="f"><label>Situação</label><select id="aSt" ${pode ? '' : 'disabled'}>${ST_PLANO.map(s => `<option ${(p.status || 'Aberta') === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
   <div class="dlgbar"><button id="aF">Fechar</button><button id="aR">Abrir o Olhar Seguro</button>${pode ? '<button class="pri" id="aS">Salvar</button>' : ''}</div>`, fim => {
    $('#aF').onclick = () => fim(); $('#aR').onclick = () => { fim(); audForm(r.id); };
    if ($('#aS')) $('#aS').onclick = async () => {
      const d = JSON.parse(JSON.stringify(r.dados)); d.itens[i].status = $('#aSt').value;
      await salvarRegistro('auditoria', r.id, r.data, d); fim(); toast('Situação atualizada'); [home, rioLista].includes(VIEW) ? VIEW() : plano();
    };
  });
}
/* Evidências da ação do plano (fotos e PDFs, dados.anexos). fixo: quem só responde pela ação acrescenta, mas não retira o que já estava */
const htmlEvid = (pode, sty) => `<div class="f c12" style="${sty || ''}"><label>Evidências (opcional)</label><div id="eL"></div>${pode ? '<div class="cbtns" style="margin-top:6px"><label class="btn sm"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-ea hidden></label><label class="btn sm"><em class="i i-clipe"></em> Anexar imagem ou PDF<input type="file" accept="image/*,.pdf,application/pdf" multiple data-ea hidden></label></div>' : ''}</div>`;
function ligaEvid(ini, pode, fixo, mudou) {
  const anx = (ini || []).slice(), n0 = fixo ? anx.length : 0;
  const mostra = () => { const cx = $('#eL'); if (!cx) return; cx.innerHTML = anx.length ? anx.map((a, i) => anexosVis({ anexos: [a] }, pode && i >= n0)).join('') : pode ? '' : '<span class="hint">Nenhuma evidência anexada.</span>';
    let j = n0; cx.querySelectorAll('[data-at]').forEach(b => { const i = j++; b.onclick = () => { anx.splice(i, 1); mostra(); mudou && mudou(); }; }); cx.querySelectorAll('[data-av=""]').forEach(b => b.disabled = true); }; mostra();
  $$('[data-ea]').forEach(el => el.onchange = async ev => { ev.stopPropagation(); const fs = [...el.files]; el.value = '';
    if (S.versaoServ && S.versaoServ < 37) return toast('Para anexar evidências, atualize antes o servidor (Código.gs, versão 37).', 6000);
    for (const f of fs) { if (anx.length >= 10) { toast('São até 10 arquivos por ação.', 4000); break; } const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (pdf && f.size > 10e6) { toast(`${f.name}: o PDF precisa ter até 10 MB.`, 5000); continue; } busy(true, 'Preparando arquivo…');
      try { const b64 = pdf ? await lerB64(f) : await prepararFoto(f); if (pdf && !b64.startsWith('JVBER')) throw Error(`${f.name} não é um PDF válido.`); let i = 1; while (anx.some(a => a.nome === `Evidência ${i}.jpg`)) i++;
        anx.push({ chave: '', nome: pdf ? f.name.slice(0, 90) : `Evidência ${i}.jpg`, mime: pdf ? 'application/pdf' : 'image/jpeg', _b64: b64 }); mudou && mudou(); } catch (e) { toast(e.message || 'Não foi possível ler o arquivo.', 5000); } finally { busy(false); } }
    mostra(); });
  return async emp => { const l = []; for (const a of anx) l.push(a._b64 ? { chave: await guardarMidia(a._b64, a.mime, 'plano:' + emp, `Ação ${hoje()} - ${a.nome}`), nome: a.nome, mime: a.mime, por: S.user.nome, em: hoje() } : a); return l; };
}
function planoForm(r, volta = plano) {
  VIEW = null; SUJO = false;
  const a = r ? r.dados : { status: 'Aberta' };
  const pode = r ? podeEditar(r) : perm().lancar;
  $('#view').innerHTML = topo(r ? 'Ação do plano' : 'Nova ação') + `<form id="fA"><div class="sec"><h2>${esc(nomeEmp(empresa(S.empresaId)))}</h2><div class="in">
   <div class="f c12"><label>Ação *</label><textarea name="acao" required>${esc(a.acao)}</textarea></div>
   <div class="f c6"><label>Origem</label><input name="origem" value="${esc(a.origem)}" placeholder="Ex.: Inspeção, Olhar Seguro, RIO, CIPA…"></div>
   <div class="f c6"><label>Responsável</label><input ${LS_RESP} name="responsavel" value="${esc(a.responsavel)}"></div>
   <div class="f c4"><label>Prazo</label><input type="date" name="prazo" value="${esc(a.prazo)}"></div>
   <div class="f c4"><label>Situação</label><select name="status">${ST_PLANO.map(s => `<option ${a.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
   <div class="f c4"><label>Concluída em</label><input type="date" name="conclusao" value="${esc(a.conclusao)}"></div>
   <div class="f c12"><label>Observações</label><textarea name="obs">${esc(a.obs)}</textarea></div>
   ${htmlEvid(pode)}
   ${r ? `<div class="c12 hint">Criada por ${esc(r.criadoPor)}${r.atualizadoPor ? ' · última alteração: ' + esc(r.atualizadoPor) : ''}${r._pendente ? ' · <b>aguardando envio ao servidor</b>' : ''}</div>` : ''}
  </div></div>
  <div class="formbar">${r && perm().excluir ? '<button type="button" class="dan" id="bDel">Excluir</button>' : ''}<div style="flex:1"></div><button type="button" id="bV">Voltar</button>${pode ? '<button class="pri">Salvar</button>' : ''}</div></form>`;
  if (!pode) $$('#fA input,#fA textarea,#fA select').forEach(x => x.disabled = true);
  const f = $('#fA'), evid = ligaEvid(a.anexos, pode, false, () => { SUJO = true; });
  f.oninput = () => { SUJO = true; };
  f.status.onchange = () => { if (f.status.value === 'Concluída' && !f.conclusao.value) f.conclusao.value = hoje(); SUJO = true; };
  ligaVolta(volta); $('#bV').onclick = () => sairTela(volta);
  f.onsubmit = async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (!d.acao.trim()) return toast('Descreva a ação.');
    const b = f.querySelector('.formbar .pri'); if (b.disabled) return; b.disabled = true; const l = await evid(r ? r.empresa : S.empresaId); if (l.length || a.anexos) d.anexos = l;
    await salvarRegistro('plano', r && r.id, hoje(), d);
    SUJO = false; toast(navigator.onLine ? 'Ação salva' : 'Ação salva no aparelho. Será enviada quando houver internet.', 4000); volta();
  };
  if ($('#bDel')) $('#bDel').onclick = async () => { if (!(await confirma('Excluir esta ação?', 'Excluir'))) return; await excluirRegistro(r); SUJO = false; toast('Ação excluída'); volta(); };
  window.scrollTo(0, 0);
}

/* ===================== FOTOS E ASSINATURAS (guardadas no aparelho) ===================== */
/* Cada imagem recebe uma chave. Fica no aparelho (store "midias") e entra na fila
   para ir à pasta do Drive. Em outro aparelho, é baixada quando há internet. */
async function guardarMidia(b64, mime, registro, nome) {
  const chave = 'm' + uid();
  await DB.put('midias', { chave, b64, mime });
  await enfileirar({ tipo: 'midia', chave, b64, mime, registro, nome });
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

/* ===================== ASSINATURA DA PRÓPRIA PESSOA =====================
   A imagem fica no Drive e o servidor só a entrega ao dono. Sai nos documentos em que
   o nome de quem assina é o nome da pessoa que está usando o portal. */
const mesmoNome = (a, b) => norm(String(a || '')).replace(/\s+/g, ' ').trim() === norm(String(b || '')).replace(/\s+/g, ' ').trim();
async function carregaAssinatura() {
  const k = (S.user || {}).assinatura; S.assSrc = '';
  if (k) { const m = await obterMidias([k]); if ((S.user || {}).assinatura === k) S.assSrc = m[k] || ''; }
}
const sigImg = (src, esq) => src ? `<img src="${src}" alt="" style="position:absolute;left:${esq ? 0 : '50%'};${esq ? '' : 'margin-left:-60px;'}bottom:100%;width:120px;height:56px;object-fit:contain;margin-bottom:-4px">` : '';
/* REGRA DO PORTAL: só o dono coloca a própria assinatura, com o próprio acesso. Ela fica guardada no documento e sai no PDF gerado por
   qualquer pessoa da equipe. Gerar o PDF de novo nunca coloca assinatura: só mostra a que já está guardada. */
const assGuarda = nome => S.assSrc && nome && mesmoNome(nome, S.user.nome) ? { chave: '', src: S.assSrc, por: nome, porId: S.user.id, em: hoje() } : null;
const assDeOutro = nome => !!String(nome || '').trim() && !mesmoNome(nome, S.user.nome) && S.usuarios.some(x => x.ativo === 'Sim' && mesmoNome(x.nome, nome));
const assImg = (nome, esq) => S.assSrc && nome && mesmoNome(nome, S.user.nome) ? sigImg(S.assSrc, esq) : '';
/* tira o fundo branco e as bordas vazias da foto/escaneamento da assinatura */
async function preparaAssinatura(arq) {
  const url = URL.createObjectURL(arq);
  try {
    const im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = () => no(Error('Formato não suportado. Use PNG ou JPG.')); im.src = url; });
    const k = Math.min(1, 900 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data; let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let i = 0; i < p.length; i += 4) {
      const a = Math.max(0, Math.min(1, (225 - (p[i] * .3 + p[i + 1] * .59 + p[i + 2] * .11)) / 110)); p[i + 3] = Math.round(a * 255);
      if (a > .25) { const n = i / 4, x = n % c.width, y = (n - x) / c.width; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    if (x1 < 0) throw Error('Não encontrei a assinatura na imagem. Use fundo branco e caneta escura.');
    g.putImageData(d, 0, 0);
    const o = document.createElement('canvas'); o.width = x1 - x0 + 9; o.height = y1 - y0 + 9; o.getContext('2d').drawImage(c, 4 - x0, 4 - y0);
    return o.toDataURL('image/png');
  } finally { URL.revokeObjectURL(url); }
}
function telaAssinatura() {
  if (!navigator.onLine) return toast('Para cadastrar a assinatura é preciso estar conectado.'); if (ehCliente() && S.versaoServ && S.versaoServ < 26) return toast('O cadastro da assinatura ainda está sendo liberado. Por enquanto, assine com o dedo na auditoria.', 6000);
  let nova = '';
  dialogo(`<h3 style="margin-top:0">Minha assinatura</h3><p class="hint">Use uma foto ou imagem da assinatura em fundo branco. Ela sai nos documentos em que <b>${esc(S.user.nome)}</b> aparece como quem assina, e só quando você mesmo gera o documento. Exceção: se você for instrutor, a secretária também emite os certificados das suas turmas com ela.</p>
   <div class="sigprev" id="asP">${S.assSrc ? `<img src="${S.assSrc}" alt="Assinatura atual">` : '<span class="hint">Nenhuma assinatura cadastrada</span>'}</div>
   <label class="btn" style="margin-top:12px"><em class="i i-imagem"></em> Escolher imagem<input type="file" accept="image/*" id="asF" hidden></label>
   <div class="dlgbar">${S.user.assinatura ? '<button class="dan" id="asR">Remover</button><div style="flex:1"></div>' : ''}<button id="asC">Cancelar</button><button class="pri" id="asS" disabled>Salvar</button></div>`, fim => {
    const grava = async b64 => { let u; try { u = await call('Salvando…', 'salvarAssinatura', S.token, b64); } catch (e) { return; }
      S.user = u; await kv.set('user', u); if (b64) await DB.put('midias', { chave: u.assinatura, b64, mime: 'image/png' }); await carregaAssinatura(); fim(); toast(b64 ? 'Assinatura salva' : 'Assinatura removida'); telaMais(); };
    $('#asC').onclick = () => fim(); if ($('#asR')) $('#asR').onclick = () => grava('');
    $('#asF').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { nova = await preparaAssinatura(f); $('#asP').innerHTML = `<img src="${nova}" alt="Nova assinatura">`; $('#asS').disabled = false; } catch (x) { toast(x.message, 5000); } };
    $('#asS').onclick = () => grava(nova.split(',')[1]);
  });
}

/* ===================== RIO – INVESTIGAÇÃO DE OCORRÊNCIAS ===================== */
const DIAS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const diaSem = d => d ? DIAS[new Date(d + 'T12:00').getDay()] : '';
const TIPO_OC = ['Acidente', 'Incidente', 'Desvio crítico'];
const TIPO_AC = ['Típico', 'Acidente de trajeto'];
const CLASSIF = ['Sem afastamento', 'Com afastamento', 'Fatal', 'Não se aplica'];
const ST_RIO = ['Pendente', 'Em andamento', 'Concluída'];
const COMK = ['tec', 'cipa', 'lider', 'colab'], COML = { tec: 'Técnico de segurança', cipa: 'CIPA', lider: 'Líder', colab: 'Colaborador' };
const numStr = d => d && d.num ? String(d.num).padStart(3, '0') + '/' + d.ano : 'Provisório';
const rioPlano = d => (d.plano || []).filter(a => a.acao);
/* Status do RIO: em aberto = começado e ainda não salvo (rascunho neste aparelho); com ação em aberto = salvo, com ação por concluir; concluído = salvo, sem ação em aberto */
const rioAb = d => rioPlano(d).filter(a => a.status !== 'Concluída');
const rioSt = d => rioAb(d).length ? 'ac' : 'ok';
const tagRio = d => rioSt(d) === 'ac' ? '<span class="tag s-pe">Com ação em aberto</span>' : '<span class="tag s-ok">Concluído</span>', TAG_RASC = '<span class="tag s-ab">Em aberto</span>';
/* Rascunhos de RIO: guardados sozinhos enquanto a pessoa preenche, só neste aparelho e só para quem começou */
const rascRio = emp => (S.rasc || []).filter(x => S.user && x.user === S.user.id && (!emp || x.emp === emp)).sort((a, b) => b.em.localeCompare(a.em));
const temRasc = () => rascRio().length > 0;
async function lerRasc() { S.rasc = (await DB.all('kv')).filter(x => /^rasc:/.test(x.k)).map(x => x.v); }
let NOVO_RIO = null, RASC_T = 0;
const rioNaoSalvo = () => !!(NOVO_RIO && CUR === NOVO_RIO && !CUR.id && $('#rPlano'));
async function guardaRasc() {
  clearTimeout(RASC_T); if (!rioNaoSalvo() || !SUJO) return false;
  CUR._rasc = CUR._rasc || uid();
  const x = { id: CUR._rasc, emp: S.empresaId, user: S.user.id, em: new Date().toISOString(), env: ((S.rasc || []).find(y => y.id === CUR._rasc) || {}).env || '', d: JSON.parse(JSON.stringify(CUR)) };
  S.rasc = (S.rasc || []).filter(y => y.id !== x.id).concat(x); await kv.set('rasc:' + x.id, x); return true;
}
async function tiraRasc(id) { clearTimeout(RASC_T); if (!id) return; S.rasc = (S.rasc || []).filter(y => y.id !== id); await DB.del('kv', 'rasc:' + id); const g = S.registros.find(y => y.id === id && y.modulo === 'riorasc' && !y.excluido); if (g) await excluirRegistro(g); }
/* Cópia do RIO em aberto para o administrador acompanhar: vai para o servidor sem fotos nem assinaturas, que ficam no aparelho até salvar */
async function enviaRasc() {
  if (!S.token || !(S.versaoServ >= 19)) return;
  let n = 0;
  for (const x of rascRio()) {
    if (x.em === x.env) continue;
    const d = JSON.parse(JSON.stringify(Object.assign({}, x.d, { fotos: [], nFotos: (x.d.fotos || []).length }))), em = x.em; delete d._rasc;
    Object.keys(d.com || {}).forEach(k => { d.com[k].ass = null; });
    if (JSON.stringify(d).length > 44000) continue;
    await salvarRegistro('riorasc', x.id, x.d.data, d, x.emp, true); n++;
    const at = (S.rasc || []).find(y => y.id === x.id); if (at) { at.env = em; await kv.set('rasc:' + x.id, at); }
  }
  if (n) sincronizar();
}
/* RIOs em aberto que estão em outros aparelhos: o administrador vê todos; os demais, só os próprios */
const rascFora = emp => { const meus = new Set(rascRio().map(x => x.id)); return S.registros.filter(g => g.modulo === 'riorasc' && !g.excluido && !meus.has(g.id) && (!emp || g.empresa === emp) && empresa(g.empresa) && (isAdm() || g.criadoPorId === S.user.id)).map(g => ({ id: g.id, emp: g.empresa, em: g.atualizado || g.criado, d: g.dados, quem: nomeUsr(g.criadoPorId), reg: g })); };
const rascTodos = emp => rascRio(emp).concat(rascFora(emp)).sort((a, b) => b.em.localeCompare(a.em));
const linRasc = x => `<tr class="cl" data-rasc="${esc(x.id)}"><td><b>RIO não salvo</b>${x.d.tipoOcorr ? ' · ' + esc(x.d.tipoOcorr) : ''}<br><span class="hint">${esc([fmtD(x.d.data), x.d.nome, x.d.local, x.quem && 'começado por ' + x.quem].filter(Boolean).join(' · '))}</span></td><td>${TAG_RASC}</td></tr>`;
['input', 'change', 'click', 'pointerup'].forEach(ev => document.addEventListener(ev, () => { if (rioNaoSalvo()) { clearTimeout(RASC_T); RASC_T = setTimeout(() => guardaRasc().catch(() => { }), 700); } }));
let RF = { q: '', tipo: '', st: '' }, CUR = null, RQ = '';   // RQ: quadro de ações aberto na página do RIO

function rioLista() {
  VIEW = rioLista; SUJO = false; modAt('rio'); CUR = null;
  const rios = regsEmp('rio'), rasc = rascTodos(S.empresaId);
  const cnt = t => rios.filter(r => r.dados.tipoOcorr === t).length;
  const acts = rios.flatMap(r => rioPlano(r.dados).filter(a => a.status !== 'Concluída')), late = acts.filter(a => a.termino && a.termino < hoje()).length;
  const q = norm(RF.q);
  const list = rios.filter(r => { const d = r.dados; return (!RF.tipo || d.tipoOcorr === RF.tipo) && (!RF.st || rioSt(d) === RF.st) && (!q || norm([numStr(d), d.nome, d.local, d.descricao, d.area, d.cargo].join(' ')).includes(q)); })
    .sort((a, b) => (b.dados.data || '').localeCompare(a.dados.data || '') || ((b.dados.num || 9999) - (a.dados.num || 9999)));
  const acRio = acoesIntegradas().filter(x => x.tipo === 'rio' && !feitaAc(x) && (RQ !== 'atr' || atrasada(x.a))).sort((x, y) => (x.a.prazo || '9').localeCompare(y.a.prazo || '9'));
  const lRasc = rasc.filter(x => (!RF.st || RF.st === 'ab') && (!RF.tipo || x.d.tipoOcorr === RF.tipo) && (!q || norm([x.d.nome, x.d.local, x.d.descricao, x.d.area, x.d.cargo].join(' ')).includes(q)));
  $('#view').innerHTML = topo('RIO – Investigação de Ocorrências') + `
   <div class="cards">
    <div class="card"><b>${rios.length}</b><span>RIOs</span></div><div class="card"><b>${cnt('Acidente')}</b><span>Acidentes</span></div>
    <div class="card"><b>${cnt('Incidente')}</b><span>Incidentes</span></div><div class="card"><b>${cnt('Desvio crítico')}</b><span>Desvios críticos</span></div>
    ${[['pend', acts.length, 'Ações pendentes', false], ['atr', late, 'Ações atrasadas', late]].map(([k, n, t, al]) => `<button class="card ${al ? 'alert' : ''}" data-rq="${k}" aria-expanded="${RQ === k}"><b>${n}</b><span>${t}</span></button>`).join('')}
   </div>
   ${RQ ? `<div class="sec qab"><h2>${RQ === 'atr' ? 'Ações atrasadas dos RIOs' : 'Ações pendentes dos RIOs'}<button class="sm" id="rqF">Fechar</button></h2>${tabAc(acRio) || `<p class="hint" style="padding:4px 20px 16px;margin:0">Nenhuma ação ${RQ === 'atr' ? 'atrasada' : 'pendente'}.</p>`}</div>` : ''}
   <div class="toolbar">
    <input id="q" placeholder="Buscar por nº, envolvido, local, descrição…" value="${esc(RF.q)}">
    <select id="ft"><option value="">Todos os tipos</option>${TIPO_OC.map(t => `<option ${RF.tipo === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <select id="fs"><option value="">Todos os status</option><option value="ab" ${RF.st === 'ab' ? 'selected' : ''}>Em aberto</option><option value="ac" ${RF.st === 'ac' ? 'selected' : ''}>Com ação em aberto</option><option value="ok" ${RF.st === 'ok' ? 'selected' : ''}>Concluído</option></select>
    ${perm().lancar ? '<button class="pri" id="bNew">+ Novo RIO</button>' : ''}
   </div>
   ${list.length || lRasc.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Nº</th><th>Data</th><th>Tipo</th><th class="hide-m">Envolvido</th><th class="hide-m">Local</th><th>Status</th><th>PDF</th></tr></thead><tbody>
    ${lRasc.map(({ id, d, quem }) => `<tr class="cl" data-rasc="${esc(id)}"><td><b>Não salvo</b>${quem ? `<br><span class="hint">${esc(quem)}</span>` : ''}</td><td style="white-space:nowrap">${fmtD(d.data)}</td><td>${d.tipoOcorr ? `<span class="tag t-${esc(d.tipoOcorr.split(' ')[0])}">${esc(d.tipoOcorr)}</span>` : '—'}</td><td class="hide-m">${esc(d.nome) || '—'}</td><td class="hide-m">${esc(d.local) || '—'}</td><td>${TAG_RASC}</td><td></td></tr>`).join('')}
    ${list.map(r => { const d = r.dados, p = rioAb(d), l = p.filter(a => a.termino && a.termino < hoje()).length;
      return `<tr class="cl" data-id="${esc(r.id)}"><td><b>${numStr(d)}</b>${r._pendente ? ' <span class="tag s-na" title="Ainda não enviado ao servidor"><em class="i i-relogio"></em></span>' : ''}</td><td style="white-space:nowrap">${fmtD(d.data)}</td>
      <td><span class="tag t-${esc((d.tipoOcorr || '').split(' ')[0])}">${esc(d.tipoOcorr)}</span></td><td class="hide-m">${esc(d.nome) || '—'}</td><td class="hide-m">${esc(d.local) || '—'}</td>
      <td>${tagRio(d)}${l ? `<br><span class="late">${l} ação(ões) atrasada(s)</span>` : ''}</td>
      <td><button class="sm" data-pdf="${esc(r.id)}" title="Baixar PDF"><em class="i i-doc"></em></button></td></tr>`; }).join('')}
   </tbody></table></div>` : `<div class="empty">${rios.length ? 'Nenhum RIO com esses filtros.' : 'Nenhum RIO registrado para esta empresa.'}</div>`}`;
  ligaVolta();
  $('#q').oninput = e => { RF.q = e.target.value; const p = e.target.selectionStart; rioLista(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  $('#ft').onchange = e => { RF.tipo = e.target.value; rioLista(); }; $('#fs').onchange = e => { RF.st = e.target.value; rioLista(); };
  const abreRq = k => { const y = window.scrollY; RQ = k; rioLista(); window.scrollTo(0, y); };
  $$('#view [data-rq]').forEach(b => b.onclick = () => abreRq(RQ === b.dataset.rq ? '' : b.dataset.rq)); if ($('#rqF')) $('#rqF').onclick = () => abreRq('');
  $$('#view [data-ac]').forEach(t => t.onclick = () => abreAcao(t.dataset.ac, t.dataset.i, rioLista));
  if ($('#bNew')) $('#bNew').onclick = () => rioForm();
  $$('tr[data-id]').forEach(tr => tr.onclick = () => rioForm(tr.dataset.id)); $$('[data-rasc]').forEach(tr => tr.onclick = () => rioForm('', tr.dataset.rasc));
  $$('[data-pdf]').forEach(b => b.onclick = async e => { e.stopPropagation(); const r = await carregaRio(b.dataset.pdf); baixarPdf(r); });
  window.scrollTo(0, 0);
}

function rioBlank() {
  const e = empresa(S.empresaId);
  return { id: '', num: null, ano: null, abertura: hoje(), empresa: nomeEmp(e), subcontratada: '', tipoOcorr: '', tipoAcid: [], classif: '',
    nome: '', matricula: '', sexo: '', idade: '', estadoCivil: '', cargo: '', area: '', admissao: '', tempoCargo: '', lider: '', fonte: '',
    data: hoje(), hora: '', diaSemana: diaSem(hoje()), local: '', descricao: '', disposicao: [{ item: '', resp: '', prazo: '' }], fotos: [], marcas: [],
    partes: '', hospitalizado: '', tipoLesao: '', causasI: ['', ''], causasB: ['', ''], custo: '',
    plano: [{ acao: '', inicio: '', termino: '', resp: '', status: 'Pendente' }],
    com: { tec: { nome: S.user.nome, data: '', ass: null }, cipa: { nome: '', data: '', ass: null }, lider: { nome: '', data: '', ass: null }, colab: { nome: '', data: '', ass: null } } };
}
/* Monta o RIO para a tela/relatório, com as imagens carregadas */
async function carregaRio(id) {
  const r = S.registros.find(x => x.id === id);
  const d = Object.assign(rioBlank(), JSON.parse(JSON.stringify(r.dados)));
  d.id = r.id; d._reg = { criadoPor: r.criadoPor, atualizadoPor: r.atualizadoPor, atualizado: r.atualizado, pendente: r._pendente, criadoPorId: r.criadoPorId };
  d.tipoAcid = (d.tipoAcid || []).map(t => t === 'Pessoal' ? 'Típico' : t);   // nome usado até a 0.20.9
  COMK.forEach(k => { d.com[k] = Object.assign({ nome: '', data: '', ass: '' }, d.com[k] || {}); });
  const chaves = (d.fotos || []).concat(COMK.map(k => d.com[k].ass)).filter(Boolean);
  busy(true, 'Abrindo RIO…'); let m; try { m = await obterMidias(chaves); } finally { busy(false); }
  d.fotos = (d.fotos || []).map(k => ({ chave: k, src: m[k] || null }));
  COMK.forEach(k => { const a = d.com[k].ass; d.com[k].ass = a ? { chave: a, src: m[a] || null } : null; });
  return d;
}
async function rioForm(id, rasc) {
  VIEW = null;
  const x = rasc && rascTodos().find(y => y.id === rasc);
  CUR = id ? await carregaRio(id) : x ? Object.assign(rioBlank(), JSON.parse(JSON.stringify(x.d))) : rioBlank();
  if (x && x.reg) CUR._fora = x;   // começado em outro aparelho: só consulta
  NOVO_RIO = id || CUR._fora ? null : CUR;
  SUJO = false; renderRio();
}
const radio = (name, opts, val) => `<div class="opts">${opts.map(o => `<label><input type="radio" name="${name}" value="${esc(o)}" ${val === o ? 'checked' : ''}>${esc(o)}</label>`).join('')}</div>`;
const checks = (name, opts, vals) => `<div class="opts">${opts.map(o => `<label><input type="checkbox" name="${name}" value="${esc(o)}" ${(vals || []).includes(o) ? 'checked' : ''}>${esc(o)}</label>`).join('')}</div>`;
const fld = (k, label, cls = 'c4', type = 'text') => `<div class="f ${cls}"><label>${label}</label><input type="${type}" data-k="${k}" value="${esc(CUR[k])}"></div>`;

function renderRio() {
  const r = CUR, reg = r._reg || {};
  const fora = r._fora, pode = !fora && (!r.id || podeEditar({ criadoPor: reg.criadoPor, criadoPorId: reg.criadoPorId }));
  $('#view').innerHTML = `
  <div class="ttl"><button id="fBack0"><em class="i i-volta"></em> Voltar</button><h2>RIO nº ${numStr(r)}${r.num ? '' : ' <span class="hint">(o número é gerado ao sincronizar)</span>'}${r.id ? '' : ' ' + TAG_RASC}</h2>
   ${reg.criadoPor ? `<div class="hint">Criado por ${esc(reg.criadoPor)}${reg.atualizadoPor ? ` · última alteração: ${esc(reg.atualizadoPor)}` : ''}${reg.pendente ? ' · <b>aguardando envio</b>' : ''}</div>` : ''}</div>
  ${fora ? `<div class="aviso"><b>RIO em aberto, começado por ${esc(fora.quem)}.</b> Última alteração em ${fmtD(diaLocal(fora.em))}. Aqui é só para consulta: quem começou continua no aparelho dele.${r.nFotos ? ` ${r.nFotos} foto(s) aparecem quando o RIO for salvo.` : ''}</div>` : ''}
  <div class="sec"><h2>Identificação</h2><div class="in">
   ${fld('abertura', 'Data de abertura', 'c4', 'date')}${fld('empresa', 'Empresa', 'c8')}
   ${fld('subcontratada', 'Parceiro – Nome', 'c12')}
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
    <label class="btn pri-o"><em class="i i-camera"></em> Tirar foto<input type="file" id="fCam" accept="image/*" capture="environment" hidden></label>
    <label class="btn"><em class="i i-imagem"></em> Galeria<input type="file" id="fPh" accept="image/*" multiple hidden></label>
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
  </div></div>
  <div class="sec"><h2>Plano de ação</h2><div class="in"><div class="c12 hint">Ações corretivas / preventivas para eliminar as causas básicas. Elas aparecem também no Plano de ação integrado da empresa.</div><div class="c12 rows" id="rPlano"></div></div></div>
  <div class="sec"><h2>Comissão da investigação</h2><div class="in" id="com"></div></div>
  <div class="formbar">${r.id && perm().excluir ? '<button class="dan" id="fDel">Excluir</button>' : r._rasc || (fora && perm().excluir) ? '<button class="dan" id="fDesc">Descartar</button>' : ''}<div style="flex:1"></div><button id="fBack">Voltar</button>${r.id ? '<button id="fPrint"><em class="i i-print"></em> Imprimir</button><button id="fPdf"><em class="i i-doc"></em> PDF</button>' : ''}${pode ? '<button class="pri" id="fSave">Salvar</button>' : ''}</div>`;

  $$('[data-k]').forEach(el => el.oninput = () => { CUR[el.dataset.k] = el.value; SUJO = true; if (el.dataset.k === 'data') { CUR.diaSemana = diaSem(el.value); $('#dia').value = CUR.diaSemana; } });
  $$('#view input[type=radio]').forEach(el => el.onchange = () => { CUR[el.name] = el.value; SUJO = true; });
  $$('input[name=tipoAcid]').forEach(el => el.onchange = () => { CUR.tipoAcid = $$('input[name=tipoAcid]:checked').map(i => i.value); SUJO = true; });
  $('#dia').onchange = e => { CUR.diaSemana = e.target.value; SUJO = true; };
  rowsTable('rDisp', 'disposicao', [['item', 'Item', 'text'], ['resp', 'Responsável', 'text'], ['prazo', 'Prazo', 'text']], { item: '', resp: '', prazo: '' });
  listRows('rCI', 'causasI'); listRows('rCB', 'causasB');
  rowsTable('rPlano', 'plano', [['acao', 'Ação', 'text'], ['inicio', 'Início', 'date'], ['termino', 'Término', 'date'], ['resp', 'Responsável', 'text'], ['status', 'Status', 'sel']], { acao: '', inicio: '', termino: '', resp: '', status: 'Pendente' });
  renderPhotos(); bodyMarks(); renderCom();
  if (!pode) { $$('#view input,#view textarea,#view select,#view .in button').forEach(x => x.disabled = true); $('#bodyW').style.pointerEvents = 'none'; }
  const volta = () => sairTela(rioLista);
  $('#fBack').onclick = volta; $('#fBack0').onclick = volta;
  if ($('#fSave')) $('#fSave').onclick = () => salvaRio();
  if ($('#fPrint')) $('#fPrint').onclick = async () => { if (SUJO && pode && !(await salvaRio(true))) return; imprimir(montaRelatorio(CUR)); };
  if ($('#fPdf')) $('#fPdf').onclick = async () => { if (SUJO && pode && !(await salvaRio(true))) return; baixarPdf(CUR); };
  if ($('#fDesc')) $('#fDesc').onclick = async () => { if (!(await confirma(fora ? 'Tirar este RIO em aberto da lista? O que está no aparelho de quem começou não é apagado.' : 'Descartar este RIO em aberto? O que foi preenchido será perdido.', 'Descartar'))) return; SUJO = false; if (fora) await excluirRegistro(fora.reg); else await tiraRasc(CUR._rasc); toast('RIO descartado'); rioLista(); };
  if ($('#fDel')) $('#fDel').onclick = async () => {
    if (!(await confirma('Excluir o RIO ' + numStr(CUR) + '? As ações dele saem do plano integrado.', 'Excluir'))) return;
    await excluirRegistro(S.registros.find(x => x.id === CUR.id)); SUJO = false; toast('RIO excluído'); rioLista();
  };
  window.scrollTo(0, 0);
}
/* Responsável por uma ação: campo livre com os nomes cadastrados como sugestão. A lista abre ao tocar no campo:
   primeiro os técnicos da própria empresa (perfil Cliente), depois os da Romseg e o resto da equipe. Quem não está nela, é só digitar. */
const LS_RESP = 'data-resp autocomplete="off" placeholder="Escolha ou digite"';
function nomesResp() {
  const gr = u => u.perfil === 'Cliente' ? 0 : u.perfil === 'Técnico' ? 1 : 2, visto = {};
  return S.usuarios.filter(u => u.ativo === 'Sim' && u.nome && (u.perfil !== 'Cliente' || (u.empresas || []).includes(S.empresaId))).map(u => ({ n: u.nome.trim(), g: gr(u), t: u.perfil === 'Cliente' ? 'Da empresa' : u.perfil === 'Técnico' ? 'Romseg' : u.perfil }))
    .sort((a, b) => a.g - b.g || a.n.localeCompare(b.n, 'pt-BR')).filter(x => !visto[norm(x.n)] && (visto[norm(x.n)] = 1));
}
{
  let cx = null, el = null, sel = -1;
  const fecha = () => { if (cx) cx.remove(); cx = el = null; sel = -1; };
  const lugar = () => { if (!cx) return; if (!el.isConnected) return fecha(); const b = el.getBoundingClientRect(), vh = (window.visualViewport || {}).height || innerHeight, em = vh - b.bottom - 8, ci = b.top - 8, sobe = em < 150 && ci > em;
    cx.style.cssText = `left:${b.left}px;width:${Math.max(b.width, Math.min(260, innerWidth - b.left - 8))}px;max-height:${Math.max(90, Math.min(260, sobe ? ci : em))}px;${sobe ? `bottom:${innerHeight - b.top + 4}px` : `top:${b.bottom + 4}px`}`; };
  const usa = n => { const e = el; fecha(); e.value = n; ['input', 'change'].forEach(t => e.dispatchEvent(new Event(t, { bubbles: true }))); };
  const mostra = todos => {
    const q = norm(el.value).trim(), l = nomesResp().filter(x => todos || !q || norm(x.n).includes(q)); sel = -1;
    if (!l.length) { if (cx) cx.remove(); cx = null; return; }
    if (!cx) { cx = document.createElement('div'); cx.className = 'sugR'; cx.setAttribute('role', 'listbox'); (el.closest('dialog') || document.body).appendChild(cx); cx.onpointerdown = e => { if (e.pointerType === 'mouse') e.preventDefault(); }; cx.onmousedown = e => e.preventDefault(); cx.onclick = e => { const b = e.target.closest('[data-n]'); if (b) usa(b.dataset.n); }; }
    cx.innerHTML = l.map(x => `<div role="option" data-n="${esc(x.n)}"><b>${esc(x.n)}</b><span>${esc(x.t)}</span></div>`).join(''); lugar();
  };
  document.addEventListener('focusin', e => { if (!e.target.matches || !e.target.matches('input[data-resp]') || e.target.disabled || e.target.readOnly) return; if (el !== e.target) fecha(); el = e.target; mostra(true); });
  document.addEventListener('click', e => { if (e.target.matches && e.target.matches('input[data-resp]') && !e.target.disabled && !cx) { el = e.target; mostra(true); } });
  document.addEventListener('input', e => { if (el && e.target === el && e.isTrusted) mostra(false); });
  document.addEventListener('focusout', e => { if (e.target === el) setTimeout(() => { if (el && document.activeElement !== el) fecha(); }, 150); });
  document.addEventListener('keydown', e => {
    if (!cx || e.target !== el) return; const it = [...cx.children];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : sel < 0 ? 0 : -1) + it.length) % it.length; it.forEach((x, i) => x.classList.toggle('on', i === sel)); it[sel].scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); usa(it[sel].dataset.n); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cx.remove(); cx = null; }
  }, true);
  addEventListener('scroll', e => { if (cx && e.target !== cx) lugar(); }, true); addEventListener('resize', lugar);
}
function rowsTable(cid, key, cols, empty) {
  const box = $('#' + cid); CUR[key] = CUR[key] && CUR[key].length ? CUR[key] : [Object.assign({}, empty)];
  const draw = () => {
    box.innerHTML = `<div style="overflow:auto"><table><thead><tr>${cols.map(c => `<th>${c[1]}</th>`).join('')}<th></th></tr></thead><tbody>
     ${CUR[key].map((row, i) => `<tr>${cols.map(c => `<td>${c[2] === 'sel' ? `<select data-i="${i}" data-c="${c[0]}">${ST_RIO.map(o => `<option ${row[c[0]] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`
       : c[0] === 'acao' || c[0] === 'item' ? `<textarea rows="2" style="min-height:40px;min-width:170px" data-i="${i}" data-c="${c[0]}">${esc(row[c[0]])}</textarea>`
       : `<input type="${c[2]}" ${c[0] === 'resp' ? LS_RESP : ''} data-i="${i}" data-c="${c[0]}" value="${esc(row[c[0]])}">`}</td>`).join('')}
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
    try { for (const f of fs) CUR.fotos.push({ chave: '', src: 'data:image/jpeg;base64,' + await prepararFoto(f) }); SUJO = true; guardaRasc().catch(() => { }); }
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
    Object.keys(r).forEach(k => { if (!['id', 'fotos', 'com', '_reg', '_rasc', '_fora', 'nFotos'].includes(k)) dados[k] = r[k]; });
    dados.fotos = r.fotos.map(f => f.chave).filter(Boolean);
    dados.com = {}; COMK.forEach(k => { const c = r.com[k]; dados.com[k] = { nome: c.nome, data: c.data, ass: c.ass ? c.ass.chave : '' }; });
    await salvarRegistro('rio', novo ? r.id : r.id, r.data, dados);
    if (r._rasc) { const x = r._rasc; delete r._rasc; await tiraRasc(x); }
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
  dialogo(`<h3 style="margin-top:0">RIO ${enviado ? numStr(r) + ' salvo' : 'salvo no aparelho'}</h3>
   <p>${enviado ? 'Enviado ao servidor.' : 'Ele será enviado e receberá o número definitivo assim que houver internet.'}</p><p>Status: ${tagRio(r)}</p>
   <div class="dlgbar"><button id="sL">Voltar à lista</button><button id="sN">Continuar editando</button><button class="pri" id="sP"><em class="i i-doc"></em> Baixar PDF</button></div>`, fim => {
    $('#sL').onclick = () => { fim(); rioLista(); }; $('#sN').onclick = () => fim(); $('#sP').onclick = () => { fim(); baixarPdf(CUR); };
  });
  return true;
}

/* ---------- relatório no modelo RIO (tela, impressão e PDF) ---------- */
const ck = v => `<span class="ck">${v ? '✕' : ''}</span>`;
function montaRelatorio(r) {
  const cfg = S.cfg || {};
  const head = `<table class="pt"><tr><td rowspan="2" style="width:24%;text-align:center;vertical-align:middle"><img src="img/logo-doc.png" style="height:34px"></td>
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
   <tr><td colspan="3"><b>PARCEIRO – NOME:</b> ${esc(r.subcontratada)}</td></tr>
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
    await html2pdf().set({ margin: [8, 8, 8, 8], filename: nome, image: { type: 'jpeg', quality: 0.92 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0, windowWidth: document.documentElement.clientWidth },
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
    $('#cS').onclick = async () => { try { S.cfg = await call('Salvando…', 'salvarConfig', S.token, { rio_doc: $('#cD').value.trim(), rio_rev: $('#cR').value.trim() }); await kv.set('cfg', S.cfg); fim(); toast('Configuração salva'); } catch (e) { } };
  });
}

/* ===================== INSPEÇÕES (CHECK LISTS) ===================== */
/* Cada modelo de check list fica aqui. Para criar outro, copie o bloco "posto" com um novo nome.
   O primeiro número de cada item é o código interno (as respostas ficam guardadas por ele e não muda).
   Na tela e no relatório os itens são numerados em sequência, na ordem em que aparecem aqui. */
const CHECKLISTS = {
  posto: {
    nome: 'Posto de combustíveis', titulo: 'Check list de acompanhamento de SST em postos de combustíveis',
    temas: [
      ['Documentação e treinamentos', [
        [1, 'ASO (riscos ocupacionais, validade e assinatura).'],
        [2, 'Certificados e listas de treinamentos (NR 20, Benzeno, NR 6, Procedimentos Operacionais, NR 35 e Brigada de Incêndio com CCR 005/19 e Anexo J).'],
        [3, 'Mapa de risco.'],
        [4, 'Certificado ROMSEG de implantação da NR 20.'],
        [5, 'Comprovar a disponibilização aos colaboradores das FDS dos produtos comercializados pela empresa.'],
        [7, 'Identificação do colaborador apto para trabalho em altura (NR 35).']]],
      ['Uniformes e EPI', [
        [6, 'Uniformes com faixas refletivas.'],
        [8, 'EPI ilha – luvas, botas e creme de proteção.'],
        [9, 'EPI coleta/descarregamento – luvas, botas, máscara, capacete, cinto de segurança e avental.']]],
      ['Conforto e higiene', [
        [10, 'Assentos para descanso e sinalização.'],
        [11, 'Fornecimento de papel toalha.'],
        [21, 'Banheiros com sabonete líquido, lixeira com tampa e papel toalha.'],
        [22, 'Vestiários e armários.'],
        [23, 'Área de descanso, refeição.']]],
      ['Benzeno e resíduos', [
        [12, 'Descarte de resíduos contaminados, recipiente identificado na cor laranja.'],
        [13, 'Ausência de flanelas para uso de limpeza em componentes contendo benzeno.'],
        [20, 'Existência de rodilhas em cada um dos bicos de abastecimento contendo benzeno.']]],
      ['Sinalização e tráfego', [
        [14, 'Redutor de velocidade.'],
        [15, 'Placa de sinalização de 10 km/h.'],
        [16, 'Placas fotoluminescentes – todas as faces ou ângulos.'],
        [17, 'Placas Proibido Fumar – todas as faces ou ângulos.'],
        [18, 'Placas de sinalização Benzeno.'],
        [19, 'Placas de sinalização Desarme automático.']]],
      ['Combate a incêndio', [
        [24, 'Controle de inspeção de extintores.']]]
    ]
  },
  gro: {
    nome: 'GRO – Gerenciamento de Riscos Ocupacionais', titulo: 'Relatório de auditoria – GRO',
    temas: [
      ['Programas de segurança', [
        [1, 'O plano de ação do PGR está sendo executado?'],
        [2, 'Os ASOs estão atualizados?'],
        [4, 'Foi elaborado o relatório analítico do PCMSO?'],
        [5, 'A forma de acompanhamento do PGR está sendo atualizada?'],
        [6, 'Foi emitida a CAT e RAT?'],
        [7, 'Todas as funções/cargos e riscos estão mapeados no PGR, sem função ou risco novo fora do programa?'],
        [8, 'Os assentos e mobiliários estão adequados conforme a NR-17 – Ergonomia?']]],
      ['Inspeções de segurança', [
        [9, 'Há extintores e hidrantes de incêndio no local de trabalho?'],
        [10, 'Os extintores de incêndio e hidrantes estão devidamente carregados, com lacres e dentro do prazo de validade?'],
        [11, 'Foi realizada a inspeção de segurança nos veículos da empresa?'],
        [30, 'A área possui as sinalizações de segurança necessárias?'],
        [31, 'As escadas possuem guarda-corpo e corrimão?'],
        [33, 'Local livre de riscos de acidente visíveis?'],
        [34, 'Possui kit de primeiros socorros e está adequado?']]],
      ['Capacitação / qualificação', [
        [12, 'A equipe foi treinada em Prevenção e Combate a Incêndio?'],
        [13, 'A equipe conhece como proceder em caso de incidentes e acidentes?'],
        [14, 'A equipe foi treinada no plano de emergência?'],
        [15, 'A equipe participou do treinamento admissional?'],
        [16, 'A documentação do processo eleitoral da CIPA está completa (treinamento, lista de inscrição, lista de votação, cédulas de votação, ata de eleição e de posse, calendário anual das reuniões e atas de reunião)?'],
        [17, 'Todos os colaboradores possuem a capacitação/qualificação necessária?']]],
      ['Ordem, limpeza e arrumação', [
        [18, 'Local de trabalho limpo e organizado?'],
        [19, 'Possui coletores de resíduos?'],
        [20, 'Baldes de resíduos do banheiro têm tampa e pedal de acionamento?'],
        [21, 'O banheiro tem papel toalha e sabonete líquido?'],
        [22, 'Fiação elétrica protegida, sem partes expostas?'],
        [23, 'Existe o controle de higienização dos banheiros e bebedouros?'],
        [24, 'Existe o controle de troca do filtro do bebedouro?'],
        [25, 'Ferramentas e equipamentos estão em perfeito estado de uso?']]],
      ['EPIs', [
        [26, 'EPIs adequados à função?'],
        [27, 'Estão sendo utilizados corretamente?'],
        [28, 'Existe local adequado para a guarda dos EPIs?'],
        [29, 'Os registros de entrega dos EPIs estão adequados?']]]
    ]
  },
  geral: {
    nome: 'Auditoria geral – Diagnóstico de SST', parcial: true, titulo: 'Relatório de diagnóstico de Segurança e Saúde do Trabalho (SST)',
    temas: [
      ["NR-1 — Disposições gerais e gerenciamento de riscos", [
        [1, "Comprovação de entrega de ordens de serviço", "NR 1 – 1.7 b)"],
        [2, "Treinamento admissional", "NR 1 – 1.7"],
        [4, "Evidências da execução das ações do plano de ação", "NR 1 – 1.5.5.2"],
        [5, "Inclusão de regras de conduta a respeito do assédio sexual e de outras formas de violência nas normas internas da empresa, com ampla divulgação do seu conteúdo aos empregados e às empregadas", "1.4.1.1"],
        [6, "Fixação de procedimentos para recebimento e acompanhamento de denúncias, para apuração dos fatos e, quando for o caso, para aplicação de sanções administrativas aos responsáveis diretos e indiretos pelos atos de assédio sexual e de violência, garantido o anonimato da pessoa denunciante, sem prejuízo dos procedimentos jurídicos cabíveis", "1.4.1.1"],
        [7, "Realização, no mínimo a cada 12 (doze) meses, de ações de capacitação, de orientação e de sensibilização dos empregados e das empregadas de todos os níveis hierárquicos da empresa sobre temas relacionados à violência, ao assédio, à igualdade e à diversidade no âmbito do trabalho", "1.4.1.1"],
        [8, "A capacitação inclui: a) treinamento inicial; b) treinamento periódico; e c) treinamento eventual", "NR 1 – 1.7.1.2"],
        [9, "A capacitação está consignada nos documentos funcionais do empregado", "NR 1 – 1.7.4"]]],
      ["NR-4 — SESMT", [
        [10, "SESMT registrado por meio do sistema eletrônico disponível no portal gov.br", "NR 4 – 4.6.1"],
        [11, "Plano de trabalho elaborado, com monitoramento de metas, indicadores e resultados de segurança e saúde no trabalho", "NR 4 – 4.3"],
        [12, "Os profissionais integrantes do SESMT possuem formação e registro profissional em conformidade com a regulamentação da profissão e com os instrumentos normativos do respectivo conselho profissional, quando existente", "NR 4 – 4.3.3"]]],
      ["NR-5 — CIPA", [
        [13, "Documentação do processo eleitoral da CIPA (inscrição, votação, cédulas, atas de eleição e posse, calendário de reuniões)", "NR 5 – 5.32 / 5.14"],
        [14, "Certificado de treinamento dos membros da CIPA", "NR 5 – 5.38.1"],
        [15, "Plano de trabalho da CIPA", "NR 5 – 5.16 b)"],
        [16, "Evidências da promoção anual da SIPAT", "NR 5 – 5.16 o)"],
        [17, "A SIPAT inclui temas referentes à prevenção e ao combate ao assédio sexual e a outras formas de violência no trabalho nas suas atividades e práticas", "NR 5 – 5.47"],
        [18, "Registro da percepção dos riscos dos trabalhadores, por meio do mapa de risco ou de outra técnica ou ferramenta apropriada, com assessoria do SESMT, onde houver", "NR 1 – 1.5.3.3"],
        [19, "Calendário de reuniões da CIPA preestabelecido, com atas das reuniões ordinárias e extraordinárias", "NR 5 – 5.6.5"],
        [20, "Cópias das atas de eleição e posse fornecidas aos membros titulares e suplentes da CIPA", "NR 5 – 5.4.8"],
        [21, "Ata de eleição e ata de posse", "NR 5 – 5.5.8"],
        [22, "Toda a documentação referente à CIPA mantida no estabelecimento, à disposição da inspeção do trabalho, pelo prazo mínimo de 5 (cinco) anos", "NR 5 – 5.9.2"]]],
      ["NR-6 — EPI", [
        [23, "Plano de gerenciamento de EPIs", "Nota nº 27/2008"],
        [24, "Especificação dos EPIs adequados para cada cargo/função (planilha EPI x função)", "NR 6 – 6.6.1 a)"],
        [25, "Registro de treinamento de uso, guarda, higienização e substituição de EPI", "NR 6 – 6.6.1 d)"],
        [26, "Fichas de EPI com assinatura do colaborador e Certificado de Aprovação (CA)", "NR 6 – 6.6.1 h)"],
        [27, "Controle dos prazos de validade dos EPIs", "NR 6 – 6.9.1"]]],
      ["NR-7 — PCMSO", [
        [29, "ASO arquivado no local de trabalho e assinado (médico e colaborador)", "NR 7 – 7.4.6.1 / 7.4.6.2"],
        [30, "Relatório analítico do PCMSO apresentado e discutido na CIPA", "NR 7 – 7.5.4"],
        [31, "Emissão de CAT e relatório de investigação de acidente", "NR 7 – 7.4.4.1"],
        [32, "Relatório analítico do PCMSO", "NR 7 – 7.5.4"],
        [33, "O empregador garante a elaboração e efetiva implantação do PCMSO, custeia sem ônus para o empregado todos os procedimentos relacionados e indica médico do trabalho responsável pelo PCMSO", "NR 7 – 7.4.1"],
        [34, "O ASO indica o nome e o número de registro profissional do médico responsável pelo PCMSO, se houver", "NR 7 – 7.5.19"],
        [35, "Evidências das ações do PCMSO", ""],
        [36, "PCMSO em consonância com o PGR da unidade", ""]]],
      ["NR-9 — Avaliação e controle das exposições", [
        [38, "Avaliação das exposições ocupacionais aos agentes físicos, químicos e biológicos", "NR 9 – 9.3.1 a)"],
        [39, "Certificados de calibração dos instrumentos de medição (ex.: dosimetria de ruído)", "NR 9 – 9.3.4"]]],
      ["NR-10 — Instalações e serviços em eletricidade", [
        [40, "Prontuário das instalações elétricas (carga instalada superior a 75 kW)", "NR 10 – 10.2.4"],
        [41, "Procedimentos e instruções técnicas de segurança e medidas de controle", "NR 10 – 10.2.4 a)"],
        [42, "Documentação das inspeções e medições do sistema de proteção contra descargas atmosféricas e dos aterramentos elétricos", "NR 10 – 10.2.4"],
        [43, "Qualificação, habilitação, capacitação e autorização dos trabalhadores", "NR 10 – 10.2.4"],
        [44, "Registros de treinamento NR-10 básico e complementar", "NR 10 – 10.3.8 e 10.3.9"],
        [45, "Registros de treinamento NR-10 SEP", "NR 10 – 10.8.8"],
        [46, "Uso de bloqueio e etiqueta em energias perigosas (LOTO)", "NR 10 – 10.5"],
        [47, "Esquemas unifilares atualizados das instalações elétricas, com as especificações do sistema de aterramento e demais equipamentos e dispositivos de proteção", "NR 10 – 10.2.3"],
        [48, "Resultados dos testes de isolação elétrica realizados em equipamentos de proteção individual e coletiva", "NR 10 – 10.2.4"],
        [49, "Vestimentas de trabalho adequadas às atividades, contemplando a condutibilidade, a inflamabilidade e as influências eletromagnéticas", "NR 10 – 10.2.9.2"],
        [50, "Proibição do uso de adornos pessoais nos trabalhos com instalações elétricas ou em suas proximidades", "NR 10 – 10.2.9.3"],
        [51, "Serviços em instalações elétricas precedidos de ordens de serviço específicas, aprovadas por trabalhador autorizado, contendo no mínimo o tipo, a data, o local e as referências aos procedimentos de trabalho a serem adotados", "NR 10 – 10.11.2"],
        [52, "Carta de anuência para quem realiza atividade com eletricidade", "NR 10"],
        [53, "Atendimento aos requisitos para a concessão da autorização, por meio de anuência formal da organização", "NR 10"],
        [54, "Serviços em eletricidade nas áreas classificadas realizados somente mediante permissão de trabalho, precedida de análise de risco e procedimento de trabalho, por trabalhador autorizado", "NR 10"]]],
      ["NR-11 — Transporte, movimentação e manuseio de materiais", [
        [55, "Treinamento de segurança na operação de máquinas de movimentação de cargas e empilhamento", "NR 11"],
        [56, "Manual de instrução do fabricante do equipamento, atendendo aos requisitos da NR-12, para a correta operação e manutenção e para subsidiar a capacitação do operador", "NR 11 – Anexo I – 1.2.2"],
        [57, "Inspeção nos equipamentos e acessórios, com registros de inspeção diária de segurança", "NR 11 – Anexo I – 1.3.1"],
        [58, "Operadores de equipamentos de transporte motorizado habilitados e portando, durante o horário de trabalho, cartão de identificação com nome e fotografia, em lugar visível", "NR 11 – 11.1.6"],
        [59, "Cartão de identificação com validade de 1 (um) ano; para a revalidação, o empregado passa por exame de saúde completo, por conta do empregador", "NR 11 – 11.1.6.1"]]],
      ["NR-12 — Segurança em máquinas e equipamentos", [
        [60, "Inscrições das máquinas e equipamentos escritas na língua portuguesa (Brasil)", "NR 12 – 12.12.4"],
        [61, "Inventário atualizado das máquinas e equipamentos", "NR 12 – 12.153"],
        [62, "Procedimento de segurança e operação das máquinas e equipamentos", "NR 12 – 12.39"],
        [63, "Ordem de serviço de máquinas e equipamentos com risco de acidente", "NR 12 – 12.132.1"],
        [64, "Evidência das inspeções e da manutenção preventiva/corretiva das máquinas", "NR 12 – 12.131"],
        [65, "Capacitação (treinamento NR-12)", "NR 12 – 12.135 a 12.141"],
        [66, "Elaboração de laudo técnico das máquinas e equipamentos", "NR 12"],
        [67, "Manutenção, inspeção, reparos, limpeza, ajuste e outras intervenções executadas por profissionais capacitados, qualificados ou legalmente habilitados, formalmente autorizados pelo empregador, com as máquinas e equipamentos parados", "NR 12 – 12.11.3"],
        [68, "Bloqueio mecânico e elétrico na posição \"desligado\" ou \"fechado\" de todos os dispositivos de corte de fontes de energia, para impedir a reenergização, com cartão ou etiqueta de bloqueio contendo horário e data do bloqueio, motivo da manutenção e nome do responsável", "NR 12 – 12.11.3"]]],
      ["NR-13 — Caldeiras, vasos de pressão e tubulações", [
        [69, "Prontuário dos vasos de pressão (ex.: compressor) com PMTA e dispositivos de segurança", "NR 13 – 13.6.4"],
        [70, "Capacitação de operadores de vasos de pressão categorias I e II", "NR 13 – 13.6.4 a)"],
        [71, "Registro de segurança", "NR 13 – 13.6.4 b); 13.6.5"],
        [72, "Projeto de instalação/alteração e reparo", "NR 13 – 13.6.4 c)/d)"],
        [73, "Teste hidrostático por profissional legalmente habilitado", "NR 13 – 13.9.4"],
        [74, "Relatórios de inspeção de segurança", "NR 13 – 13.6.4 e); 13.10.8"]]],
      ["NR-15 — Atividades e operações insalubres", [
        [76, "Documentação do profissional habilitado responsável pela elaboração do laudo de insalubridade", "NR 15 – 15.4.1"]]],
      ["NR-16 — Atividades e operações perigosas", [
        [78, "Documentação do profissional habilitado responsável pela elaboração do laudo de periculosidade", "NR 16 – 16.3"]]],
      ["NR-17 — Ergonomia", [
        [80, "Planos de ação, nos termos do PGR, para as medidas de prevenção e adequações decorrentes da avaliação ergonômica preliminar e para as recomendações da AET", "NR 17 – 17.3.6"],
        [81, "Realização do treinamento ergonômico", "NR 17"]]],
      ["NR-23 — Proteção contra incêndios", [
        [82, "Plano de atendimento de emergência", "IT-17"],
        [84, "Inspeção periódica dos sistemas de combate a incêndio", "NR 23 – 23.1"],
        [85, "Trabalhadores informados sobre a utilização dos equipamentos de combate a incêndio, os procedimentos de resposta às emergências e de evacuação com segurança e os dispositivos de alarme existentes", "NR 23 – 23.3.2"],
        [86, "Realização e análise crítica de simulados", "IT-17"],
        [87, "Treinamento de prevenção e combate a incêndio", "NR 23"],
        [88, "Medidas de prevenção contra incêndios em conformidade com a legislação estadual e, quando aplicável, com as normas técnicas oficiais", "NR 23 – 23.3.1"]]],
      ["Documentos legais complementares", [
        [90, "eSocial (SST)", "Lei 8.213"],
        [91, "Programa de Proteção Auditiva (PPA)", "IN MTE 01/2004 e NHO-01"]]],
      ["NR-24 — Condições sanitárias e de conforto", [
        [92, "Instalação sanitária constituída por bacia sanitária sifonada, dotada de assento com tampo, e por lavatório", "NR 24 – 24.2.1"],
        [93, "Vestiários, quando a atividade exige vestimentas de trabalho ou uniforme com troca no próprio local, ou exige que o estabelecimento disponibilize chuveiro", "NR 24 – 24.4.1"],
        [94, "Armários de compartimentos duplos ou dois armários simples nas atividades com exposição a material infectante, substâncias tóxicas, irritantes ou aerodispersoides, ou com poeiras que impregnem a pele e as roupas", "NR 24 – 24.4.5"],
        [95, "Locais para refeições em condições de conforto e higiene, para uso nos intervalos da jornada de trabalho", "NR 24 – 24.5.1"]]],
      ["NR-26 — Sinalização de segurança", [
        [96, "Cores adotadas para comunicação de segurança nos locais de trabalho, indicando e advertindo acerca dos perigos e riscos existentes", "NR 26 – 26.3.1"],
        [97, "Cores usadas para identificar equipamentos de segurança, delimitar áreas, identificar tubulações de líquidos e gases e advertir contra riscos de acordo com as normas técnicas oficiais", "NR 26 – 26.3.2"],
        [98, "Ficha com dados de segurança (FDS) de todos os produtos químicos disponível na área de uso", "NR 26 – 26.4.3"],
        [99, "Trabalhadores treinados para compreender a rotulagem preventiva e a FDS dos produtos químicos, e sobre perigos, riscos, medidas preventivas para o uso seguro e procedimentos em situações de emergência", "NR 26 – 26.5.2"],
        [100, "Realização do treinamento de ficha de segurança", "NR 26"]]],
      ["NR-33 — Espaços confinados", [
        [101, "Responsável técnico pelo cumprimento das atribuições indicado formalmente", "NR 33 – 33.3.2"],
        [102, "Sinalização de segurança e bloqueio dos espaços confinados para evitar a entrada de pessoas não autorizadas", "NR 33 – 33.3.2"],
        [103, "Capacitação inicial e periódica dos supervisores de entrada, vigias e trabalhadores autorizados", "NR 33 – 33.3.2"],
        [104, "Treinamento de supervisor de espaço confinado", "NR 33"],
        [105, "Disponibilidade dos serviços de emergência e salvamento, e de simulados, quando da realização de trabalhos em espaços confinados", "NR 33 – 33.3.2"],
        [106, "Permissão de Entrada e Trabalho (PET) contemplando as peculiaridades dos espaços confinados da organização", "NR 33 – 33.3.2"],
        [107, "Plano de resgate elaborado", "NR 33 – 33.3.1"],
        [108, "Análise Preliminar de Riscos (APR) elaborada", "NR 33 – 33.3.1"],
        [109, "Avaliação quantitativa da atmosfera antes de realizar a atividade", "NR 33 – 33.3.3"],
        [110, "Procedimentos de segurança relacionados ao espaço confinado elaborados", "NR 33 – 33.3.2"],
        [111, "Aptidão para trabalhos em espaços confinados consignada no ASO, nos termos da NR-07", "NR 33 – 33.5.19.2"]]],
      ["NR-35 — Trabalho em altura", [
        [112, "Evidência da gestão do trabalho em altura e autorização dos integrantes", "NR 35 – 35.2.1"],
        [113, "Análise de risco (APR) e procedimento operacional", "NR 35 – 35.2.1 b)/c)"],
        [114, "Capacitação para trabalho em altura (carga horária, conteúdo, certificados)", "NR 35 – 35.3"],
        [115, "Exame específico de aptidão para trabalho em altura no ASO", "NR 35 – 35.4.1"],
        [116, "Realização da Análise de Risco (AR) e, quando aplicável, emissão da Permissão de Trabalho (PT)", "NR 35 – 35.3"],
        [117, "Inspeção de EPIs, acessórios e sistemas de ancoragem", "NR 35 – 35.5.2.2"]]]
    ]
  }
};
const RESP_CL = { C: ['Conforme', 's-ok'], P: ['Parcial', 's-ab'], NC: ['Não conforme', 's-nc'], NA: ['N/A', 's-na'] };
const opcoesCL = m => Object.keys(RESP_CL).filter(k => k !== 'P' || m.parcial);
const pedeMotivo = r => r === 'NC' || r === 'P';   // não conforme e parcial exigem descrição
const itensCL = m => m.temas.flatMap(t => t[1]);
/* número exibido (sequência 1, 2, 3…) a partir do código interno */
const numCL = (m, n) => itensCL(m).findIndex(x => x[0] === +n) + 1;
const modeloCL = d => CHECKLISTS[d.modelo] || CHECKLISTS.posto;
/* Conformidade = (conformes + metade dos parciais) ÷ (conformes + parciais + não conformes). "Não se aplica" não entra na conta. */
function calcInsp(d) {
  const res = d.resp || {};
  const conta = its => { const o = { c: 0, p: 0, nc: 0, na: 0, sr: 0 }; its.forEach(([n]) => { const r = (res[n] || {}).r; r === 'C' ? o.c++ : r === 'P' ? o.p++ : r === 'NC' ? o.nc++ : r === 'NA' ? o.na++ : o.sr++; }); o.pct = o.c + o.p + o.nc ? (o.c + o.p / 2) / (o.c + o.p + o.nc) * 100 : null; return o; };
  const m = modeloCL(d);
  return Object.assign(conta(itensCL(m)), { temas: m.temas.map(t => Object.assign({ nome: t[0] }, conta(t[1]))) });
}
const pctTxt = p => p == null ? '—' : (Math.round(p * 10) / 10).toLocaleString('pt-BR') + '%';
const corPct = p => p == null ? '#b0bec5' : p >= 90 ? '#007f68' : p >= 70 ? '#e0a100' : '#c62828';
const nivelPct = p => p == null ? '' : p >= 90 ? 'Bom · 90% ou mais' : p >= 70 ? 'Regular · 70% a 89%' : 'Crítico · abaixo de 70%';
let INS = null;

function inspLista() {
  VIEW = inspLista; SUJO = false; modAt('inspecao'); INS = null;
  const regs = regsEmp('inspecao').sort((a, b) => (b.dados.data || '').localeCompare(a.dados.data || '') || (b.criado || '').localeCompare(a.criado || ''));
  const fin = regs.filter(r => r.dados.status === 'Finalizada'), pcts = fin.map(r => calcInsp(r.dados).pct).filter(p => p != null);
  const media = pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null;
  $('#view').innerHTML = topo('Inspeções – check lists') + `
   <div class="cards">
    <div class="card"><b>${regs.length}</b><span>Inspeções</span></div>
    <div class="card"><b>${fin.length}</b><span>Finalizadas</span></div>
    <div class="card ${regs.length - fin.length ? 'alert' : ''}"><b>${regs.length - fin.length}</b><span>Em andamento</span></div>
    <div class="card"><b style="color:${corPct(media)}">${pctTxt(media)}</b><span>Conformidade média</span></div>
   </div>
   <div class="toolbar"><div style="flex:1"></div>${perm().lancar ? '<button class="pri" id="bNova">+ Nova inspeção</button>' : ''}</div>
   ${regs.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Data</th><th>Check list</th><th class="hide-m">Inspecionado por</th><th>Conformidade</th><th>Situação</th><th>PDF</th></tr></thead><tbody>
    ${regs.map(r => { const d = r.dados, c = calcInsp(d);
      return `<tr class="cl" data-id="${esc(r.id)}"><td style="white-space:nowrap">${fmtD(d.data)}${r._pendente ? ' <span class="tag s-na" title="Ainda não enviada ao servidor"><em class="i i-relogio"></em></span>' : ''}</td><td>${esc(modeloCL(d).nome)}</td>
      <td class="hide-m">${esc(d.auditor) || '—'}</td><td><b style="color:${corPct(c.pct)}">${pctTxt(c.pct)}</b>${c.nc ? ` <span class="hint">· ${c.nc} NC</span>` : ''}${c.p ? ` <span class="hint">· ${c.p} parcial</span>` : ''}</td>
      <td><span class="tag ${d.status === 'Finalizada' ? 's-ok' : 's-ab'}">${d.status === 'Finalizada' ? 'Finalizada' : 'Em andamento'}</span></td>
      <td><button class="sm" data-pdf="${esc(r.id)}" title="Baixar PDF"><em class="i i-doc"></em></button></td></tr>`; }).join('')}
   </tbody></table></div>` : '<div class="empty">Nenhuma inspeção registrada para esta empresa.</div>'}`;
  ligaVolta();
  if ($('#bNova')) $('#bNova').onclick = novaInsp;
  $$('tr[data-id]').forEach(tr => tr.onclick = () => inspForm(tr.dataset.id));
  $$('[data-pdf]').forEach(b => b.onclick = async e => { e.stopPropagation(); pdfInsp(await carregaInsp(b.dataset.pdf)); });
  window.scrollTo(0, 0);
}
function novaInsp() {
  const ks = Object.keys(CHECKLISTS);
  if (ks.length === 1) return inspForm(null, ks[0]);
  dialogo(`<h3 style="margin-top:0">Nova inspeção</h3><div class="f"><label>Check list</label><select id="nM">${ks.map(k => `<option value="${k}">${esc(CHECKLISTS[k].nome)}</option>`).join('')}</select></div>
   <div class="dlgbar"><button id="nC">Cancelar</button><button class="pri" id="nO">Começar</button></div>`, fim => {
    $('#nC').onclick = () => fim(); $('#nO').onclick = () => { const m = $('#nM').value; fim(); inspForm(null, m); };
  });
}
/* Abre a inspeção com os anexos carregados (do aparelho ou, se faltar, do Drive) */
async function carregaInsp(id) {
  const r = S.registros.find(x => x.id === id);
  const d = JSON.parse(JSON.stringify(r.dados));
  d.id = r.id; d.resp = d.resp || {};
  d._reg = { criadoPor: r.criadoPor, criadoPorId: r.criadoPorId, atualizadoPor: r.atualizadoPor, pendente: r._pendente };
  const ch = Object.values(d.resp).map(x => x.anexo && x.anexo.chave).concat(ASS_INSP.map(c => (d[c] || {}).chave)).filter(Boolean);
  let m = {}; if (ch.length) { busy(true, 'Abrindo inspeção…'); try { m = await obterMidias(ch); } finally { busy(false); } }
  Object.values(d.resp).forEach(x => { if (x.anexo) x.anexo.src = m[x.anexo.chave] || null; });
  ASS_INSP.forEach(c => { if (d[c]) { d[c].src = m[d[c].chave] || null; d[c].ct = conteudoInsp(d); } });
  return d;
}
/* assinaturas da inspeção, colhidas no resultado: assin = quem inspecionou (só quando não tem a cadastrada); assinAc = quem acompanhou */
const ASS_INSP = ['assin', 'assinAc'];
/* o que foi assinado: se mudar depois, a assinatura de quem acompanhou cai; a de quem inspecionou, só se outra pessoa mudou */
const conteudoInsp = d => JSON.stringify([d.data, d.comentarios || '', Object.keys(d.resp).filter(n => d.resp[n].r || d.resp[n].anexo).map(n => { const x = d.resp[n], a = x.anexo; return [n, x.r || '', pedeMotivo(x.r) ? x.nc || '' : '', a ? a.chave || 'nova' + (a.src || '').length : '']; })]);
function confereAssInsp() {
  const d = INS, ct = conteudoInsp(d), caiu = [];
  if (d.assin && (!mesmoNome(d.assin.por, d.auditor) || (d.assin.ct !== ct && d.assin.porId !== S.user.id))) { d.assin = null; caiu.push('quem inspecionou'); }
  if (d.assinAc && (!mesmoNome(d.assinAc.por, d.acompanhante) || d.assinAc.ct !== ct)) { d.assinAc = null; caiu.push('quem acompanhou'); }
  if (caiu.length) { SUJO = true; toast(`A inspeção mudou depois de assinada: é preciso colher de novo a assinatura de ${caiu.join(' e de ')}.`, 7000); }
}
function assinaInsp(pode) {
  const d = INS, fez = a => { a.ct = conteudoInsp(d); }, cad = !d.assin && assImg(d.auditor);
  if (cad) $('#aAs').innerHTML = `<img class="sigok" src="${S.assSrc}" alt="Assinatura cadastrada de ${esc(d.auditor)}"><p class="hint" style="margin:6px 0">${esc(d.auditor)} · assinatura cadastrada, fica guardada na inspeção ao finalizar</p>`;
  else quadroAss(d, 'auditor', pode && !!String(d.auditor || '').trim(), 'assin', '', fez);
  if (!d.assinAc && pode && !String(d.acompanhante || '').trim()) $('#aAs2').innerHTML = '<p class="hint" style="margin:0">Escreva o nome para abrir o quadro de assinatura.</p>';
  else quadroAss(d, 'acompanhante', pode, 'assinAc', '2', fez);
}
async function inspForm(id, modelo) {
  VIEW = null;
  INS = id ? await carregaInsp(id) : { id: '', modelo: modelo || 'posto', data: hoje(), auditor: S.user.nome || S.user.login, acompanhante: '', comentarios: '', status: 'Em andamento', resp: {} };
  SUJO = false; renderInsp();
}
const podeInsp = () => !INS.id || podeEditar({ criadoPor: (INS._reg || {}).criadoPor, criadoPorId: (INS._reg || {}).criadoPorId });

/* Validade dos documentos da empresa: os que ela possui (com registro e que se aplicam) */
const nomeCurtoDoc = n => String(n).split(' - ')[0];
function docsAtuais() {
  return validadesDe(S.empresaId).filter(x => x.d && !x.d.naoAplica)
    .map(x => ({ nome: nomeCurtoDoc(x.doc.nome), emissao: x.d.emissao || '', venc: x.d.vencimento || '', st: x.st }));
}
/* inspeção finalizada guarda as datas daquele dia; em andamento mostra as atuais */
const docsInsp = d => d.status === 'Finalizada' && Array.isArray(d.docs) ? d.docs : docsAtuais();
const stDoc = x => ST_VAL[x.st] ? ST_VAL[x.st][0] : 's-na';
const txtDoc = x => x.st === 'vencido' ? 'Vencido' : x.st === 'avencer' ? 'A vencer' : x.st === 'indet' ? 'Indeterminada' : 'Em dia';
function blocoValidades() {
  const v = validadesDe(S.empresaId), sem = v.filter(x => x.st === 'sem'), venc = v.filter(x => x.st === 'vencido'), av = v.filter(x => x.st === 'avencer');
  const docs = docsAtuais(), nada = !v.some(x => x.d);
  return `<div class="ibox"><div class="ilbl" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>Validade dos documentos</span><button type="button" class="sm" id="iVal">Abrir controle de validades</button></div>
   ${nada ? '<div class="al v" style="cursor:default"><em class="i i-alerta"></em> <span><b>Controle de validades não preenchido.</b> Preencha antes de concluir a inspeção.</span></div>' : ''}
   ${venc.length ? `<div class="al v" style="cursor:default"><em class="i i-alerta"></em> <span><b>Vencido(s):</b> ${venc.map(x => esc(nomeCurtoDoc(x.doc.nome)) + ' (' + fmtD(x.d.vencimento) + ')').join(' · ')}</span></div>` : ''}
   ${av.length ? `<div class="al a" style="cursor:default"><em class="i i-relogio"></em> <span><b>A vencer:</b> ${av.map(x => esc(nomeCurtoDoc(x.doc.nome)) + ' (' + fmtD(x.d.vencimento) + ')').join(' · ')}</span></div>` : ''}
   ${!nada && sem.length ? `<div class="al a" style="cursor:default"><em class="i i-alerta"></em> <span><b>Sem registro:</b> ${sem.map(x => esc(nomeCurtoDoc(x.doc.nome))).join(' · ')}. Registre a emissão ou marque "não se aplica".</span></div>` : ''}
   ${docs.length ? `<div class="vdocs">${docs.map(x => `<div><b>${esc(x.nome)}</b><span>${x.venc ? 'Vence ' + fmtD(x.venc) : 'Emitido ' + fmtD(x.emissao)}</span><i class="tag ${stDoc(x)}">${txtDoc(x)}</i></div>`).join('')}</div>` : ''}
  </div>`;
}
function cardQ(n, txt, ref) {
  const x = INS.resp[n] || {}, r = x.r, a = x.anexo, nc = r === 'NC', pa = r === 'P', ops = opcoesCL(modeloCL(INS));
  return `<div class="qcard ${nc ? 'nc' : pa ? 'pa' : r ? 'ok' : ''}" data-q="${n}">
   <div class="qt"><b>${numCL(modeloCL(INS), n)}.</b> ${esc(txt)}${ref ? `<span class="qref">${esc(ref)}</span>` : ''}</div>
   <div class="qb ${ops.length > 3 ? 'qb4' : ''}">${ops.map(k => `<button type="button" class="${r === k ? 'on ' + k : ''}" data-r="${k}">${k === 'NA' ? 'N/A' : RESP_CL[k][0]}</button>`).join('')}</div>
   ${nc || pa ? `<label class="qlbl ${pa ? 'pa' : ''}">${pa ? 'Motivo do parcial *' : 'Descrição da não conformidade *'}</label><textarea data-nc="${n}" rows="2" placeholder="${pa ? 'O que falta para ficar conforme?' : 'O que foi encontrado?'}">${esc(x.nc)}</textarea>` : ''}
   ${a ? `<div class="qan">${a.mime === 'application/pdf' ? '<span class="qpdf">PDF</span>' : a.src ? `<img src="${a.src}" alt="Anexo do item ${numCL(modeloCL(INS), n)}">` : '<span class="qpdf">foto</span>'}
      <div><div>${esc(a.nome || (a.mime === 'application/pdf' ? 'arquivo.pdf' : 'foto.jpg'))}</div><button type="button" class="lnk dan" data-rm="${n}">Remover</button></div></div>`
    : `<label class="qadd"><em class="i i-clipe"></em> Anexar foto ou arquivo<input type="file" accept="image/*,application/pdf" data-up="${n}" hidden></label>`}
  </div>`;
}
function progInsp() {
  const c = calcInsp(INS), tot = c.c + c.p + c.nc + c.na + c.sr, resp = tot - c.sr;
  return `<div class="qprog"><div style="display:flex;justify-content:space-between"><span>Progresso</span><b>${resp} de ${tot} respondidas</b></div>
   <div class="qbar"><i style="width:${tot ? resp / tot * 100 : 0}%"></i></div>
   <div class="qchips"><span class="tag s-ok">${c.c} conformes</span>${c.p || opcoesCL(modeloCL(INS)).includes('P') ? `<span class="tag s-ab">${c.p} parciais</span>` : ''}<span class="tag s-nc">${c.nc} não conformes</span><span class="tag s-na">${c.na} N/A</span></div></div>`;
}
function renderInsp() {
  const d = INS, m = modeloCL(d), reg = d._reg || {}, pode = podeInsp();
  $('#view').innerHTML = `<div id="insF"><div class="ttl"><button id="iBack0"><em class="i i-volta"></em> Voltar</button><h2>Inspeção – ${esc(m.nome)}</h2>
   ${reg.criadoPor ? `<div class="hint">Criada por ${esc(reg.criadoPor)}${reg.atualizadoPor ? ' · última alteração: ' + esc(reg.atualizadoPor) : ''}${reg.pendente ? ' · <b>aguardando envio</b>' : ''}</div>` : ''}</div>
   <div class="sec"><h2>${esc(nomeEmp(empresa(S.empresaId)))}</h2><div class="in">
    <div class="f c4"><label>Data da inspeção</label><input type="date" data-k="data" value="${esc(d.data)}"></div>
    <div class="f c4"><label>Inspecionado por</label><input data-k="auditor" value="${esc(d.auditor)}"></div>
    <div class="f c4"><label>Acompanhado por</label><input data-k="acompanhante" value="${esc(d.acompanhante)}" placeholder="Nome de quem acompanhou"></div>
   </div></div>
   ${blocoValidades()}
   <div id="iProg">${progInsp()}</div>
   ${m.temas.map((t, i) => `<div class="qtema"><span>${i + 1} · ${esc(t[0])}</span>${pode ? `<button type="button" class="sm" data-tna="${i}">Tema não se aplica</button>` : ''}</div>${t[1].map(([n, txt, ref]) => cardQ(n, txt, ref)).join('')}`).join('')}
   <div class="sec"><h2>Encerramento</h2><div class="in">
    <div class="f c12"><label>Comentários finais</label><textarea data-k="comentarios" rows="4">${esc(d.comentarios)}</textarea></div>
   </div></div>
   <div class="formbar">${d.id && perm().excluir ? '<button class="dan" id="iDel">Excluir</button>' : ''}<div style="flex:1"></div><button id="iBack">Voltar</button>${pode ? '<button id="iSave">Salvar rascunho</button>' : ''}<button class="pri" id="iRes">Ver resultado</button></div></div>`;
  const v = $('#insF');
  $$('[data-k]').forEach(el => el.oninput = () => { INS[el.dataset.k] = el.value; SUJO = true; });
  const troca = n => { const it = itensCL(m).find(x => x[0] === n); const c = v.querySelector(`[data-q="${n}"]`); c.outerHTML = cardQ(n, it[1], it[2]); $('#iProg').innerHTML = progInsp(); if (!pode) travaInsp(); };
  v.onclick = async e => {
    const tb = e.target.closest('[data-tna]');
    if (tb && pode) {
      const t = m.temas[+tb.dataset.tna];
      if (!(await confirma(`Marcar todos os itens de "${t[0]}" como Não se aplica?`, 'Marcar N/A'))) return;
      t[1].forEach(([n]) => { const x = INS.resp[n] = INS.resp[n] || {}; x.r = 'NA'; delete x.nc; troca(n); });
      SUJO = true; return;
    }
    const b = e.target.closest('[data-r],[data-rm]'); if (!b || !pode) return;
    const n = +b.closest('[data-q]').dataset.q, x = INS.resp[n] = INS.resp[n] || {};
    if (b.dataset.r) { x.r = x.r === b.dataset.r ? '' : b.dataset.r; if (pedeMotivo(x.r)) setTimeout(() => { const t = v.querySelector(`[data-nc="${n}"]`); if (t) t.focus(); }, 30); }
    else delete x.anexo;
    SUJO = true; troca(n);
  };
  v.oninput = e => { const t = e.target; if (t.dataset.nc) { INS.resp[+t.dataset.nc].nc = t.value; SUJO = true; } };
  v.onchange = async e => {
    const t = e.target; if (!t.dataset.up) return;
    const n = +t.dataset.up, f = t.files[0]; t.value = ''; if (!f) return;
    busy(true, 'Preparando anexo…');
    try {
      let an;
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        if (f.size > 500000) throw Error('O PDF deve ter até 500 KB. Para arquivos maiores, tire uma foto da página principal.');
        const b64 = await new Promise((ok, no) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result).split(',')[1]); rd.onerror = () => no(Error('Não foi possível ler o arquivo.')); rd.readAsDataURL(f); });
        an = { chave: '', mime: 'application/pdf', nome: f.name.slice(0, 80), src: 'data:application/pdf;base64,' + b64 };
      } else an = { chave: '', mime: 'image/jpeg', nome: (f.name || 'foto').replace(/\.\w+$/, '').slice(0, 70) + '.jpg', src: 'data:image/jpeg;base64,' + await prepararFoto(f) };
      (INS.resp[n] = INS.resp[n] || {}).anexo = an; SUJO = true; troca(n);
    } catch (x) { toast(x.message, 5000); } finally { busy(false); }
  };
  if (!pode) travaInsp();
  const volta = () => sairTela(inspLista);
  $('#iBack').onclick = volta; $('#iBack0').onclick = volta;
  $('#iVal').onclick = async () => { if (SUJO && podeInsp()) { if (!(await salvaInsp())) return; toast('Inspeção salva como rascunho. Depois, volte em Inspeções para continuar.', 5000); } else SUJO = false; validades(); };
  if ($('#iSave')) $('#iSave').onclick = async () => { if (await salvaInsp()) toast(navigator.onLine ? 'Rascunho salvo' : 'Salvo no aparelho. Será enviado quando houver internet.', 4000); };
  $('#iRes').onclick = () => { if (pode && SUJO) salvaInsp().then(ok => ok && resultadoInsp()); else resultadoInsp(); };
  if ($('#iDel')) $('#iDel').onclick = async () => { if (!(await confirma('Excluir esta inspeção?', 'Excluir'))) return; await excluirRegistro(S.registros.find(x => x.id === INS.id)); SUJO = false; toast('Inspeção excluída'); inspLista(); };
  window.scrollTo(0, 0);
}
function travaInsp() { $$('#view input,#view textarea,#view .qb button').forEach(x => x.disabled = true); $$('#view .qadd,#view [data-rm]').forEach(x => x.style.display = 'none'); }

/* Salva no aparelho e envia (anexos novos entram na fila do Drive) */
async function salvaInsp(finalizar) {
  const d = INS;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) return toast('Informe a data da inspeção.'), false;
  const novo = !d.id; d.id = d.id || uid();
  confereAssInsp();
  // ao finalizar, a assinatura cadastrada de quem inspecionou fica na inspeção e sai no PDF gerado por qualquer pessoa da equipe; só o próprio dono faz isso
  if (finalizar && !d.assin) d.assin = assGuarda(d.auditor);
  busy(true, 'Salvando…');
  try {
    const resp = {};
    for (const [n, x] of Object.entries(d.resp)) {
      if (x.anexo && !x.anexo.chave && x.anexo.src) x.anexo.chave = await guardarMidia(x.anexo.src.split(',')[1], x.anexo.mime, d.id);
      if (!x.r && !x.anexo) continue;
      resp[n] = { r: x.r || '' };
      if (pedeMotivo(x.r) && x.nc) resp[n].nc = x.nc;
      if (x.anexo && x.anexo.chave) resp[n].anexo = { chave: x.anexo.chave, mime: x.anexo.mime, nome: x.anexo.nome, item: numCL(modeloCL(d), n) };
    }
    const dados = { modelo: d.modelo, data: d.data, auditor: d.auditor, acompanhante: d.acompanhante, comentarios: d.comentarios, status: finalizar ? 'Finalizada' : (d.status || 'Em andamento'), resp };
    for (const c of ASS_INSP) { const a = d[c]; if (!a) continue;
      if (!a.chave && a.src) a.chave = await guardarMidia(a.src.split(',')[1], 'image/png', d.id);
      a.ct = conteudoInsp(d); if (a.chave) dados[c] = { chave: a.chave, por: a.por, porId: a.porId, em: a.em }; }
    dados.docs = d.status === 'Finalizada' && !finalizar && Array.isArray(d.docs) ? d.docs : docsAtuais();   // datas dos documentos no dia da inspeção
    await salvarRegistro('inspecao', novo ? d.id : d.id, d.data, dados);
    d.status = dados.status; d.docs = dados.docs;
    if (navigator.onLine) { busy(true, 'Enviando ao servidor…'); await esperarSync(); busy(false); }
  } finally { busy(false); }
  const s = S.registros.find(x => x.id === d.id);
  if (s) d._reg = { criadoPor: s.criadoPor, criadoPorId: s.criadoPorId, atualizadoPor: s.atualizadoPor, pendente: s._pendente };
  SUJO = false; return true;
}

/* ---------- gráfico (desenhado em imagem: sai igual na tela, na impressão e no PDF) ---------- */
function donutImg(c, px) {
  const cv = document.createElement('canvas'), s = px * 2; cv.width = cv.height = s;
  const g = cv.getContext('2d'), r = s * .4, lw = s * .11, cx = s / 2;
  g.lineWidth = lw; g.lineCap = 'butt';
  const tot = c.c + c.p + c.nc;
  g.strokeStyle = '#e3e9e6'; g.beginPath(); g.arc(cx, cx, r, 0, Math.PI * 2); g.stroke();
  let ini = -Math.PI / 2;
  [[c.c, '#007f68'], [c.p, '#e0a100'], [c.nc, '#c62828']].forEach(([v, cor]) => { if (!v) return; const fim = ini + Math.PI * 2 * v / tot; g.strokeStyle = cor; g.beginPath(); g.arc(cx, cx, r, ini, fim); g.stroke(); ini = fim; });
  g.fillStyle = '#20352e'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `800 ${s * .17}px Arial, sans-serif`; g.fillText(pctTxt(c.pct), cx, cx - s * .03);
  g.fillStyle = '#5d6b66'; g.font = `${s * .065}px Arial, sans-serif`; g.fillText('conformidade', cx, cx + s * .1);
  return cv.toDataURL('image/png');
}
const barras = c => c.temas.map(t => `<div class="ibar"><div><span>${esc(t.nome)}</span><b>${pctTxt(t.pct)}</b></div><p><i style="width:${t.pct == null ? 0 : t.pct}%;background:${corPct(t.pct)}"></i></p></div>`).join('');

function resultadoInsp() {
  confereAssInsp();
  const d = INS, m = modeloCL(d), c = calcInsp(d), pode = podeInsp();
  const ncs = itensCL(m).filter(([n]) => (d.resp[n] || {}).r === 'NC'), pas = itensCL(m).filter(([n]) => (d.resp[n] || {}).r === 'P');
  $('#view').innerHTML = `<div class="ttl"><button id="rBack0"><em class="i i-volta"></em> Perguntas</button><h2>Resultado da inspeção</h2></div>
   <p class="hint" style="margin-top:-6px">${esc(nomeEmp(empresa(S.empresaId)))} · ${fmtD(d.data)} · ${esc(m.nome)}</p>
   ${blocoValidades()}
   ${c.sr ? `<div class="al a" style="cursor:default;width:100%"><em class="i i-relogio"></em> <span><b>${c.sr} pergunta(s) sem resposta.</b> Responda todas para finalizar.</span></div>` : ''}
   <div class="ires">
    <div class="ibox idon"><img src="${donutImg(c, 150)}" width="150" height="150" alt="${pctTxt(c.pct)} de conformidade">
     <div><div><i style="background:#007f68"></i><b>${c.c}</b> conformes</div><div><i style="background:#c62828"></i><b>${c.nc}</b> não conformes</div>${c.p || m.parcial ? `<div><i style="background:#e0a100"></i><b>${c.p}</b> parciais</div>` : ''}<div><i style="background:#b0bec5"></i><b>${c.na}</b> não se aplica</div>
     ${c.pct != null ? `<span class="tag" style="background:${corPct(c.pct)}1f;color:${corPct(c.pct)};margin-top:6px">${nivelPct(c.pct)}</span>` : ''}</div></div>
    <div class="ibox"><div class="ilbl">Conformidade por tema</div>${barras(c)}</div>
   </div>
   <div class="ibox"><div class="ilbl" style="color:#a31515">Não conformidades · ${ncs.length}</div>
    ${ncs.length ? ncs.map(([n, t]) => `<div class="incl"><span>${numCL(m, n)}</span><div><b>${esc(t)}</b><div class="hint">${esc((d.resp[n] || {}).nc) || '<i>sem descrição</i>'}</div></div></div>`).join('') : '<p class="hint">Nenhuma não conformidade.</p>'}
   </div>
   ${pas.length ? `<div class="ibox"><div class="ilbl" style="color:#8a5a00">Parciais · ${pas.length}</div>${pas.map(([n, t]) => `<div class="incl pa"><span>${numCL(m, n)}</span><div><b>${esc(t)}</b><div class="hint">${esc((d.resp[n] || {}).nc) || '<i>sem motivo</i>'}</div></div></div>`).join('')}</div>` : ''}
   <div class="sec"><h2>Assinaturas</h2><div class="in">
    <div class="f c6"><label>Inspecionado por</label><input value="${esc(d.auditor)}" disabled><div id="aAs" style="margin-top:10px"></div></div>
    <div class="f c6"><label for="rAc">Acompanhado por</label><input id="rAc" value="${esc(d.acompanhante)}" placeholder="Nome de quem acompanhou" ${pode ? '' : 'disabled'}><div id="aAs2" style="margin-top:10px"></div></div>
   </div></div>
   <div class="formbar"><button id="rBack">Voltar às perguntas</button><div style="flex:1"></div><button id="rPrint"><em class="i i-print"></em> Imprimir</button>${pode ? '<button class="pri" id="rFim">Finalizar e gerar PDF</button>' : '<button class="pri" id="rPdf"><em class="i i-doc"></em> PDF</button>'}</div>`;
  assinaInsp(pode);
  $('#rAc').oninput = () => { const v = $('#rAc').value, tinha = !!String(d.acompanhante || '').trim(); d.acompanhante = v; SUJO = true; if ($('#aAn2')) $('#aAn2').textContent = v; if (tinha !== !!v.trim() && !d.assinAc) assinaInsp(pode); };
  $('#rAc').onchange = () => { if (d.assinAc && !mesmoNome(d.assinAc.por, d.acompanhante)) { d.assinAc = null; toast('O nome mudou: é preciso assinar de novo.', 5000); assinaInsp(pode); } };
  $('#rBack').onclick = $('#rBack0').onclick = renderInsp;
  $('#rPrint').onclick = () => imprimir(montaInsp(INS));
  $('#iVal').onclick = () => sairTela(validades);
  if ($('#rPdf')) $('#rPdf').onclick = () => pdfInsp(INS);
  if ($('#rFim')) $('#rFim').onclick = async () => {
    if (c.sr) return toast(`Faltam ${c.sr} pergunta(s) sem resposta.`, 4000);
    const sem = ncs.concat(pas).filter(([n]) => !String((d.resp[n] || {}).nc || '').trim());
    if (sem.length) return toast('Descreva a não conformidade ou o motivo do parcial do(s) item(ns) ' + sem.map(x => numCL(m, x[0])).sort((a, b) => a - b).join(', ') + '.', 5000);
    const semAss = [!d.assin && !assImg(d.auditor) ? 'de quem inspecionou' : '', !d.assinAc && String(d.acompanhante || '').trim() ? 'de quem acompanhou' : ''].filter(Boolean);
    if (semAss.length && !(await confirma(`Falta a assinatura ${semAss.join(' e ')}. Finalizar com o espaço em branco?`, 'Finalizar'))) return;
    if (!(await salvaInsp(true))) return;
    toast('Inspeção finalizada'); await pdfInsp(INS); resultadoInsp();
  };
  window.scrollTo(0, 0);
}

/* ---------- relatório (impressão e PDF) ---------- */
const CSS_INSP = `<style>
  .insp{font-family:Arial,Helvetica,sans-serif;color:#20352e;background:#fff;font-size:9.5pt;line-height:1.4}
  .insp *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .insp .ih{display:flex;align-items:center;gap:14px;padding-bottom:10px;border-bottom:2px solid #007f68}
  .insp .ih img{height:36px}.insp .ih h1{margin:2px 0 0;font-size:15pt;line-height:1.2;color:#20352e}
  .insp .ik{font-size:7.5pt;font-weight:bold;letter-spacing:.1em;text-transform:uppercase;color:#007f68}
  .insp .igrid{display:flex;gap:8px;margin:12px 0}.insp .igrid>div{flex:1;background:#f3f6f5;border-radius:8px;padding:8px 10px}
  .insp .igrid small{display:block;font-size:7pt;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;color:#5d6b66}.insp .igrid b{font-size:9.5pt}
  .insp .ichart{display:flex;gap:12px;margin-bottom:12px;page-break-inside:avoid}
  .insp .ichart>div{border:1px solid #dbe4e0;border-radius:10px;padding:12px}
  .insp .idn{width:34%;text-align:center}.insp .idn img{width:130px;height:130px}.insp .idn p{margin:4px 0 0;font-size:8.5pt;color:#5d6b66}
  .insp .ilbl{font-size:7.5pt;font-weight:bold;letter-spacing:.08em;text-transform:uppercase;color:#5d6b66;margin-bottom:6px;text-align:left}
  .insp .ibar{margin-bottom:6px}.insp .ibar>div{display:flex;justify-content:space-between;font-size:8.5pt}.insp .ibar p{margin:2px 0 0;height:6px;background:#eef2f1;border-radius:6px;overflow:hidden}.insp .ibar i{display:block;height:6px;border-radius:6px}
  .insp h2{font-size:11pt;color:#245b43;margin:6px 0 2px}
  .insp .itema{font-size:7.5pt;font-weight:bold;letter-spacing:.08em;text-transform:uppercase;color:#245b43;padding:8px 0 3px;page-break-after:avoid}
  .insp .iq{border-top:1px solid #e6ecea;page-break-inside:avoid}
  .insp .il{display:flex;align-items:center;gap:8px;padding:4px 0}.insp .in{width:18px;color:#78909c;font-weight:bold;font-size:8.5pt}.insp .it{flex:1}.insp .iref{display:block;font-size:7.5pt;color:#78909c}
  .insp .ich{font-size:7.5pt;font-weight:bold;border-radius:8px;padding:1px 7px;white-space:nowrap;background:#eceff1;color:#455a64}
  .insp .ich.C{background:#dcf3e5;color:#0f6b36}.insp .ich.P{background:#fff1d6;color:#8a5a00}.insp .inc.pa{border-color:#f0d08c;border-left-color:#e0a100;background:#fffcf3}.insp .inc.pa .incl2{color:#8a5a00}.insp .ich.NC{background:#fde2e2;color:#a31515}.insp .ich.AV{background:#fff1d6;color:#8a5a00}
  .insp .ivt{width:100%;border-collapse:collapse;margin:4px 0 10px;font-size:8.5pt;page-break-inside:avoid}.insp .ivt th{text-align:left;font-size:7pt;letter-spacing:.06em;text-transform:uppercase;color:#5d6b66;padding:4px 6px;border-bottom:1px solid #cfdad4}.insp .ivt td{padding:4px 6px;border-bottom:1px solid #eef2f1}
  .insp .inc{display:flex;gap:10px;margin:0 0 6px 26px;border:1px solid #f3cdcd;border-left:3px solid #c62828;background:#fffafa;border-radius:0 8px 8px 0;padding:7px 9px;font-size:8.5pt}
  .insp .inc img{width:120px;height:90px;object-fit:cover;border-radius:5px;flex:none}
  .insp .incl2{font-size:7pt;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;color:#a31515}
  .insp .iarq{margin-top:4px;color:#5d6b66;font-size:8pt}
  .insp .icom{border-left:3px solid #007f68;background:#f3f6f5;border-radius:0 8px 8px 0;padding:9px 11px;margin-top:12px;page-break-inside:avoid}
  .insp .ifot{display:flex;flex-wrap:wrap;gap:8px}.insp .ifot>div{width:23.5%;font-size:7.5pt;color:#5d6b66;page-break-inside:avoid}.insp .ifot img{width:100%;height:95px;object-fit:cover;border-radius:6px;display:block;margin-bottom:3px}
  .insp .iass{display:flex;gap:30px;margin-top:58px;page-break-inside:avoid}.insp .iass>div{position:relative;flex:1;border-top:1px solid #9aa8a3;padding-top:4px;font-size:8.5pt;color:#5d6b66}
  .insp .irod{margin-top:14px;font-size:7.5pt;color:#90a4ae;text-align:right}
  .insp .ag{display:flex;gap:12px;border:1px solid #dbe4e0;border-radius:10px;padding:10px;margin-bottom:9px;page-break-inside:avoid}.insp .ag>img{width:215px;height:161px;object-fit:cover;border-radius:6px;flex:none}
  .insp .ag>div{flex:1;min-width:0}.insp .agt{display:flex;align-items:center;gap:8px;margin-bottom:5px}.insp .agt b{flex:1;font-size:10pt;color:#245b43}.insp .ag small{display:block;font-size:7pt;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;color:#5d6b66;margin-top:5px}
  .insp .agl{display:flex;gap:16px}.insp .agl>div{flex:1}
  </style>`;
function montaInsp(d) {
  const m = modeloCL(d), c = calcInsp(d), e = empresa(S.empresaId) || {};
  const chip = r => r ? `<span class="ich ${r}">${RESP_CL[r][0] === 'N/A' ? 'Não se aplica' : RESP_CL[r][0]}</span>` : '<span class="ich">Sem resposta</span>';
  const anexo = a => !a ? '' : a.mime === 'application/pdf' ? `<div class="iarq"><em class="i i-doc"></em> Arquivo anexo: ${esc(a.nome || 'arquivo.pdf')}</div>` : a.src ? `<img src="${a.src}">` : '';
  const outras = [];
  const itens = m.temas.map(t => `<div class="itema">${esc(t[0])}</div>` + t[1].map(([n, txt, ref]) => {
    const x = d.resp[n] || {};
    if (!pedeMotivo(x.r) && x.anexo && (x.anexo.src || x.anexo.mime === 'application/pdf')) outras.push([n, txt, x.anexo]);
    return `<div class="iq"><div class="il"><span class="in">${String(numCL(m, n)).padStart(2, '0')}</span><span class="it">${esc(txt)}${ref ? `<span class="iref">${esc(ref)}</span>` : ''}</span>${chip(x.r)}</div>
     ${pedeMotivo(x.r) ? `<div class="inc ${x.r === 'P' ? 'pa' : ''}">${x.anexo && x.anexo.src && x.anexo.mime !== 'application/pdf' ? `<img src="${x.anexo.src}">` : ''}<div><div class="incl2">${x.r === 'P' ? 'Motivo do parcial' : 'Descrição da não conformidade'}</div><div>${esc(x.nc).replace(/\n/g, '<br>') || '—'}</div>${x.anexo && x.anexo.mime === 'application/pdf' ? anexo(x.anexo) : ''}</div></div>` : ''}</div>`;
  }).join('')).join('');
  return `<div class="insp">${CSS_INSP}
  <div class="ih"><img src="img/logo-doc.png"><div style="flex:1"><div class="ik">Romseg · Segurança e Saúde do Trabalho</div><h1>${esc(m.titulo)}</h1></div></div>
  <div class="igrid"><div style="flex:2"><small>Empresa</small><b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `<div style="font-size:8pt;color:#5d6b66">CNPJ ${esc(e.cnpj)}</div>` : ''}</div>
   <div><small>Data da inspeção</small><b>${fmtD(d.data)}</b></div><div><small>Inspecionado por</small><b>${esc(d.auditor) || '—'}</b></div><div><small>Acompanhado por</small><b>${esc(d.acompanhante) || '—'}</b></div></div>
  <div class="ichart"><div class="idn"><div class="ilbl">Índice de conformidade</div><img src="${donutImg(c, 130)}"><p><b style="color:#007f68">${c.c}</b> C · <b style="color:#c62828">${c.nc}</b> NC${c.p || m.parcial ? ` · <b style="color:#b07d00">${c.p}</b> P` : ''} · <b>${c.na}</b> N/A</p></div>
   <div style="flex:1"><div class="ilbl">Conformidade por tema</div>${barras(c)}</div></div>
  ${(() => { const ds = docsInsp(d); return ds.length ? `<h2>Validade dos documentos</h2><table class="ivt"><tr><th>Documento</th><th>Emissão</th><th>Vencimento</th><th>Situação</th></tr>${ds.map(x => `<tr><td><b>${esc(x.nome)}</b></td><td>${fmtD(x.emissao) || '—'}</td><td>${x.venc ? fmtD(x.venc) : 'Indeterminada'}</td><td><span class="ich ${x.st === 'vencido' ? 'NC' : x.st === 'avencer' ? 'AV' : x.st === 'indet' ? '' : 'C'}">${txtDoc(x)}</span></td></tr>`).join('')}</table>` : ''; })()}
  <h2>Check list</h2>${itens}
  ${d.comentarios ? `<div class="icom"><div class="ilbl">Comentários finais</div>${esc(d.comentarios).replace(/\n/g, '<br>')}</div>` : ''}
  ${outras.length ? `<h2 style="margin-top:14px">Outros registros</h2><div class="ifot">${outras.map(([n, t, a]) => `<div>${a.mime === 'application/pdf' ? `<div class="iarq" style="height:95px;display:flex;align-items:center;justify-content:center;background:#f3f6f5;border-radius:6px">${esc(a.nome)}</div>` : `<img src="${a.src}">`}<b style="color:#20352e">Item ${String(numCL(m, n)).padStart(2, '0')}</b> · ${esc(t.length > 50 ? t.slice(0, 48) + '…' : t)}</div>`).join('')}</div>` : ''}
  <div class="iass"><div>${d.assin && d.assin.src ? sigImg(d.assin.src, true) : ''}<b style="color:#20352e">${esc(d.auditor)}</b><br>Inspecionado por</div><div>${d.assinAc && d.assinAc.src ? sigImg(d.assinAc.src, true) : ''}<b style="color:#20352e">${esc(d.acompanhante) || '&nbsp;'}</b><br>Acompanhado por</div></div>
  <div class="irod">Portal ROMSEG · Gestão Integrada de SST</div></div>`;
}
async function pdfInsp(d) {
  busy(true, 'Gerando PDF…'); const w = document.createElement('div');
  try {
    await libPdf();
    w.style.cssText = 'position:fixed;left:-12000px;top:0;width:194mm;background:#fff'; w.innerHTML = montaInsp(d); document.body.appendChild(w);
    await Promise.all([...w.querySelectorAll('img')].map(i => i.complete ? 1 : new Promise(z => { i.onload = i.onerror = z; })));
    const e = empresa(S.empresaId) || {};
    const nome = 'Inspecao_' + (d.data || hoje()) + '_' + String(nomeEmp(e)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf';
    await html2pdf().set({ margin: [10, 8, 10, 8], filename: nome, image: { type: 'jpeg', quality: 0.92 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0, windowWidth: document.documentElement.clientWidth },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css'], avoid: ['.iq', '.ichart', '.icom', '.ifot>div', '.iass'] } }).from(w.firstChild).save();
    toast('PDF baixado: ' + nome); return true;
  } catch (x) { toast(x.message || 'Erro ao gerar o PDF', 5000); return false; }
  finally { w.remove(); busy(false); }
}

/* ===================== AUDITORIA / OLHAR SEGURO (antes Patrulha) =====================
   Cada ocorrência tem local, descrição, ação, responsável, prazo e situação, com no máximo uma foto (opcional).
   As ações aparecem no plano de ação integrado da empresa. */
let AUD = null;
const novaOc = () => ({ id: uid(), local: '', desc: '', acao: '', resp: '', prazo: '', status: 'Aberta', foto: null });
const tagAc = p => p.status === 'Concluída' ? ['s-ok', 'Concluída'] : atrasada(p) ? ['s-nc', 'Atrasada'] : p.status === 'Em andamento' ? ['s-pe', 'Em andamento'] : ['s-ab', 'Aberta'];
const podeAud = () => !AUD.id || (ehCliente() ? (AUD._reg || {}).criadoPorId === S.user.id : false) || podeEditar({ criadoPor: (AUD._reg || {}).criadoPor, criadoPorId: (AUD._reg || {}).criadoPorId });
/* "Auditorias de segurança" junta a auditoria comportamental e o Olhar Seguro, em abas */
const abasAud = qual => `<div class="abas" role="tablist">${[['comp', 'Comportamental'], ['pat', 'Olhar Seguro']].map(([k, t]) => `<button role="tab" aria-selected="${k === qual}" class="${k === qual ? 'on' : ''}" data-aba="${k}">${t}</button>`).join('')}</div>`;
function cabAud(qual) {
  if (!ehCliente()) return topo('Auditorias de segurança') + abasAud(qual);
  const minhas = (S.user.empresas || []).map(empresa).filter(Boolean);
  return `<div class="cab"><div><small>${esc(nomeEmp(empresa(S.empresaId)))}</small><h1>Auditorias de segurança</h1></div>${minhas.length > 1 ? `<div class="cbtns"><select id="iE" aria-label="Empresa">${minhas.map(x => `<option value="${esc(x.id)}" ${x.id === S.empresaId ? 'selected' : ''}>${esc(nomeEmp(x))}</option>`).join('')}</select></div>` : ''}</div>${abasAud(qual)}`;
}
function ligaAud(volta) {
  $$('[data-aba]').forEach(b => b.onclick = () => b.dataset.aba === 'pat' ? audLista() : compLista()); if (!ehCliente()) return ligaVolta();
  if ($('#iE')) $('#iE').onchange = ev => { S.empresaId = ev.target.value; kv.set('empresa', S.empresaId); volta(); };
}
const patVelho = () => { if (!ehCliente() || !(S.versaoServ && S.versaoServ < 26)) return false; toast('O Olhar Seguro ainda está sendo liberado. Tente mais tarde.', 6000); return true; };
function audLista() {
  VIEW = audLista; SUJO = false; modAt('auditoria'); AUD = null;
  if (ehCliente()) { menu('auditoria'); $('#empTopo').textContent = nomeEmp(empresa(S.empresaId)); }
  const regs = regsEmp('auditoria').sort((a, b) => (b.dados.data || '').localeCompare(a.dados.data || '') || (b.criado || '').localeCompare(a.criado || ''));
  const oc = regs.flatMap(r => r.dados.itens || []), ab = oc.filter(p => p.acao && p.status !== 'Concluída');
  $('#view').innerHTML = cabAud('pat') + `
   <div class="cards"><div class="card"><b>${regs.length}</b><span>Olhar Seguro</span></div><div class="card"><b>${oc.length}</b><span>Ocorrências</span></div>
    <div class="card"><b>${ab.length}</b><span>Ações em aberto</span></div><div class="card ${ab.some(atrasada) ? 'alert' : ''}"><b>${ab.filter(atrasada).length}</b><span>Ações atrasadas</span></div></div>
   <div class="toolbar"><div style="flex:1"></div>${perm().lancar || ehCliente() ? '<button class="pri" id="bNova">+ Novo Olhar Seguro</button>' : ''}</div>
   ${regs.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Data</th><th class="hide-m">Responsável</th><th>Ocorrências</th><th>Situação</th><th>PDF</th></tr></thead><tbody>
    ${regs.map(r => { const d = r.dados, n = (d.itens || []).length, c = (d.itens || []).filter(p => p.status === 'Concluída').length;
      return `<tr class="cl" data-id="${esc(r.id)}"><td style="white-space:nowrap">${fmtD(d.data)}${d.hora ? ` <span class="hint">${esc(d.hora)}</span>` : ''}${r._pendente ? ' <span class="tag s-na" title="Ainda não enviada ao servidor"><em class="i i-relogio"></em></span>' : ''}</td><td class="hide-m">${esc(d.responsavel) || '—'}</td>
      <td>${n}${n ? ` <span class="hint">· ${c} concluída(s)</span>` : ''}</td><td><span class="tag ${d.status === 'Finalizada' ? 's-ok' : 's-ab'}">${d.status === 'Finalizada' ? 'Finalizado' : 'Em andamento'}</span></td>
      <td><button class="sm" data-pdf="${esc(r.id)}" title="Baixar PDF" aria-label="Baixar PDF"><em class="i i-doc"></em></button></td></tr>`; }).join('')}
   </tbody></table></div>` : '<div class="empty">Nenhum Olhar Seguro registrado para esta empresa.</div>'}`;
  ligaAud(audLista);
  if ($('#bNova')) $('#bNova').onclick = () => { if (!patVelho()) audForm(); };
  $$('tr[data-id]').forEach(tr => tr.onclick = () => audForm(tr.dataset.id));
  $$('[data-pdf]').forEach(b => b.onclick = async e => { e.stopPropagation(); pdfAud(await carregaAud(b.dataset.pdf)); });
  window.scrollTo(0, 0);
}
/* o que foi assinado: se outra pessoa mudar isto depois, a assinatura cai. Situação, responsável e prazo das ações mudam com o tempo e não contam */
const conteudoAud = d => JSON.stringify([d.data, d.hora || '', d.acompanhante || '', d.comentarios || '', d.itens.map(x => [x.local, x.desc, x.acao, x.foto ? x.foto.chave || 'nova' : ''])]);
/* quadro para o auditor assinar com o dedo (ou o mouse). Guarda só a parte desenhada */
const assinaAud = pode => quadroAss(AUD, 'responsavel', pode);
function quadroAss(d, k, pode, c = 'assin', s = '', fez) {   // d: a auditoria; k: campo com o nome de quem assina; c: onde guarda a assinatura; s: final dos ids, quando há dois quadros na tela; fez: chamada ao assinar
  const a = d[c], box = $('#aAs' + s), cad = !a && assImg(d[k]), outro = k !== 'acompanhante' && assDeOutro(d[k]), guarda = k === 'responsavel' ? 'finalizar' : 'salvar';
  if (a) box.innerHTML = `${a.src ? `<img class="sigok" src="${a.src}" alt="Assinatura de ${esc(a.por)}">` : '<p class="hint">Assinatura guardada. A imagem aparece quando houver internet.</p>'}<p class="hint" style="margin:6px 0">${esc(a.por)} · ${fmtD(a.em)}</p>${pode && !outro ? `<button type="button" class="sm" id="aAl${s}">Assinar de novo</button>` : ''}`;
  else if (!pode) box.innerHTML = '<p class="hint">Ainda não assinada.</p>';
  else if (outro) box.innerHTML = `<p class="hint" style="margin:0">Só ${esc(d[k])} pode assinar, entrando no portal com o próprio acesso.</p>`;
  else box.innerHTML = `<p class="hint" style="margin:0 0 8px">Assine com o dedo no quadro abaixo${cad ? `. Se deixar em branco, a sua assinatura cadastrada entra ao ${guarda}` : ''}.${!cad && d[k] && mesmoNome(d[k], S.user.nome) ? ' Para não precisar desenhar, cadastre a sua em Mais › Minha assinatura.' : ''}</p><canvas class="sig sigg" id="aAc${s}" aria-label="Quadro para assinar"></canvas><div class="cbtns" style="margin-top:8px"><button type="button" class="sm" id="aAx${s}">Limpar</button>${cad ? `<button type="button" class="sm" id="aAu${s}">Usar minha assinatura</button>` : ''}</div><p class="hint" style="margin:8px 0 0" id="aAn${s}">${esc(d[k])}</p>`;
  if ($('#aAl' + s)) $('#aAl' + s).onclick = () => { d[c] = null; SUJO = true; quadroAss(d, k, pode, c, s, fez); };
  // só o próprio responsável vê o botão; a imagem fica guardada na auditoria e sai no PDF gerado por qualquer pessoa da equipe
  if ($('#aAu' + s)) $('#aAu' + s).onclick = () => { if (!S.assSrc || !mesmoNome(d[k], S.user.nome)) return quadroAss(d, k, pode, c, s, fez); d[c] = { chave: '', src: S.assSrc, por: d[k], porId: S.user.id, em: hoje() }; SUJO = true; if (fez) fez(d[c]); quadroAss(d, k, pode, c, s, fez); };
  const cv = $('#aAc' + s); if (!cv) return;
  const q = cv.getBoundingClientRect(); cv.width = q.width * 2; cv.height = q.height * 2; const cx = cv.getContext('2d'); cx.scale(2, 2); cx.lineWidth = 2.4; cx.lineCap = cx.lineJoin = 'round'; cx.strokeStyle = '#0b2a4a';
  let on = false, tam = 0, ant = null, x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0; const p = e => { const b = cv.getBoundingClientRect(); return [Math.max(0, Math.min(b.width, e.clientX - b.left)), Math.max(0, Math.min(b.height, e.clientY - b.top))]; };
  const lim = ([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  cv.onpointerdown = e => { on = true; cv.setPointerCapture(e.pointerId); ant = p(e); lim(ant); cx.beginPath(); cx.moveTo(...ant); };
  cv.onpointermove = e => { if (!on) return; const n = p(e); tam += Math.hypot(n[0] - ant[0], n[1] - ant[1]); ant = n; lim(n); cx.lineTo(...n); cx.stroke(); };
  cv.onpointerup = cv.onpointercancel = () => { if (!on) return; on = false; if (tam <= 40) return;   // um toque sem querer não vale como assinatura
    const o = document.createElement('canvas'), f = 6; o.width = Math.ceil((x1 - x0 + 2 * f) * 2); o.height = Math.ceil((y1 - y0 + 2 * f) * 2); o.getContext('2d').drawImage(cv, (f - x0) * 2, (f - y0) * 2);
    d[c] = { chave: '', src: o.toDataURL('image/png'), por: d[k], porId: S.user.id, em: hoje() }; SUJO = true; if (fez) fez(d[c]); };
  $('#aAx' + s).onclick = () => { d[c] = null; quadroAss(d, k, pode, c, s, fez); };
}
async function carregaAud(id) {
  const r = S.registros.find(x => x.id === id), d = JSON.parse(JSON.stringify(r.dados));
  d.id = r.id; d.itens = d.itens || []; d._reg = { criadoPor: r.criadoPor, criadoPorId: r.criadoPorId, atualizadoPor: r.atualizadoPor, pendente: r._pendente };
  const ch = d.itens.map(x => x.foto).concat((d.assin || {}).chave).filter(Boolean);
  let m = {}; if (ch.length) { busy(true, 'Abrindo Olhar Seguro…'); try { m = await obterMidias(ch); } finally { busy(false); } }
  if (d.assin) { d.assin.src = m[d.assin.chave] || null; d._antes = conteudoAud(Object.assign({}, d, { itens: d.itens.map(x => Object.assign({}, x, { foto: x.foto ? { chave: x.foto } : null })) })); }
  d.itens.forEach(x => { x.foto = x.foto ? { chave: x.foto, src: m[x.foto] || null } : null; });
  return d;
}
async function audForm(id) {
  VIEW = null;
  AUD = id ? await carregaAud(id) : { id: '', data: hoje(), hora: new Date().toTimeString().slice(0, 5), responsavel: S.user.nome, acompanhante: '', comentarios: '', status: 'Em andamento', itens: [novaOc()] };
  SUJO = false; renderAud();
}
function renderAud() {
  const d = AUD, reg = d._reg || {}, pode = podeAud(), sit = !pode && ehCliente() && d.itens.some(x => x.acao);   // sit: o técnico da empresa muda só a situação das ações
  const cp = (i, k, rot, cls, t) => `<div class="f ${cls}"><label>${rot}</label>${t === 'area' ? `<textarea data-o="${i}.${k}" rows="2">${esc(d.itens[i][k])}</textarea>` : `<input ${t ? `type="${t}"` : ''} ${k === 'resp' ? LS_RESP : ''} data-o="${i}.${k}" value="${esc(d.itens[i][k])}">`}</div>`;
  $('#view').innerHTML = `<div id="auF"><div class="ttl"><button id="aBack0"><em class="i i-volta"></em> Voltar</button><h2>Olhar Seguro</h2>
   ${reg.criadoPor ? `<div class="hint">Criado por ${esc(reg.criadoPor)}${reg.pendente ? ' · <b>aguardando envio</b>' : ''}</div>` : ''}</div>
   <div class="sec"><h2>${esc(nomeEmp(empresa(S.empresaId)))}</h2><div class="in">
    <div class="f c6"><label>Data</label><input type="date" data-k="data" value="${esc(d.data)}"></div><div class="f c6"><label>Horário</label><input type="time" data-k="hora" value="${esc(d.hora)}"></div>
    <div class="f c6"><label>Responsável pelo Olhar Seguro</label><input ${LS_RESP} data-k="responsavel" value="${esc(d.responsavel)}"></div>
    <div class="f c6"><label>Acompanhado por</label><input data-k="acompanhante" value="${esc(d.acompanhante)}" placeholder="Nome de quem acompanhou"></div></div></div>
   <div class="grp">Ocorrências</div>
   ${d.itens.map((x, i) => `<div class="qcard" data-oc="${i}"><div class="ocab"><b>Ocorrência ${i + 1}</b>${pode ? `<button type="button" class="sm dan" data-rmo="${i}">Remover</button>` : ''}</div>
    <div class="ocor"><div class="ofoto">${x.foto ? `${x.foto.src ? `<img src="${x.foto.src}" alt="Foto da ocorrência ${i + 1}">` : '<span class="hint">Foto indisponível sem internet</span>'}${pode ? `<button type="button" class="sm dan" data-rmf="${i}">Remover foto</button>` : ''}`
      : pode ? `<label class="btn"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-ft="${i}" hidden></label><label class="btn"><em class="i i-imagem"></em> Galeria<input type="file" accept="image/*" data-ft="${i}" hidden></label><span class="hint">Opcional · 1 foto</span>` : '<span class="hint">Sem foto</span>'}</div>
     <div class="in">${cp(i, 'local', 'Local', 'c12')}${cp(i, 'desc', 'Descrição da não conformidade *', 'c12', 'area')}${cp(i, 'acao', 'Plano de ação', 'c12', 'area')}${cp(i, 'resp', 'Responsável', 'c4')}${cp(i, 'prazo', 'Prazo', 'c4', 'date')}
      <div class="f c4"><label>Situação</label><select data-o="${i}.status">${ST_PLANO.map(t => `<option ${x.status === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div></div></div></div>`).join('')}
   ${pode ? '<button type="button" id="aAdd">+ Adicionar ocorrência</button>' : ''}
   <div class="sec" style="margin-top:24px"><h2>Comentários finais</h2><div class="in"><div class="f c12"><textarea data-k="comentarios" rows="3" aria-label="Comentários finais">${esc(d.comentarios)}</textarea></div></div></div>
   <div class="sec"><h2>Assinatura do responsável</h2><div class="in"><div class="c12" id="aAs"></div></div></div>
   <div class="formbar">${d.id && podeExcAud(S.registros.find(x => x.id === d.id)) ? '<button class="dan" id="aDel">Excluir</button>' : ''}<div style="flex:1"></div><button id="aBack">Voltar</button>${pode ? '<button id="aSave">Salvar rascunho</button><button class="pri" id="aFim">Finalizar e gerar PDF</button>' : `<button ${sit ? '' : 'class="pri"'} id="aPdf">Gerar PDF</button>${sit ? '<button class="pri" id="aSit">Salvar situação</button>' : ''}`}</div></div>`;
  const re = () => { const y = window.scrollY; renderAud(); window.scrollTo(0, y); };
  $$('#auF [data-k]').forEach(el => el.oninput = () => { d[el.dataset.k] = el.value; SUJO = true; });
  assinaAud(pode); { const rs = $('#auF [data-k=responsavel]'); rs.addEventListener('input', () => { if ($('#aAn')) $('#aAn').textContent = d.responsavel; });
    rs.onchange = () => { if (d.assin && !mesmoNome(d.assin.por, d.responsavel)) { d.assin = null; toast('O responsável mudou: é preciso assinar de novo.', 5000); } assinaAud(pode); }; }
  $$('#auF [data-o]').forEach(el => el.oninput = el.onchange = () => { const [i, k] = el.dataset.o.split('.'); d.itens[+i][k] = el.value; SUJO = true; });
  $$('#auF [data-ft]').forEach(el => el.onchange = async () => { const f = el.files[0]; el.value = ''; if (!f) return; busy(true, 'Preparando foto…');
    try { d.itens[+el.dataset.ft].foto = { chave: '', src: 'data:image/jpeg;base64,' + await prepararFoto(f) }; SUJO = true; re(); } catch (x) { toast(x.message, 5000); } finally { busy(false); } });
  $$('#auF [data-rmf]').forEach(b => b.onclick = () => { d.itens[+b.dataset.rmf].foto = null; SUJO = true; re(); });
  $$('#auF [data-rmo]').forEach(b => b.onclick = async () => { const x = d.itens[+b.dataset.rmo]; if ((x.desc || x.acao || x.foto) && !(await confirma('Remover esta ocorrência? A ação dela também sai do plano de ação.', 'Remover'))) return; d.itens.splice(+b.dataset.rmo, 1); SUJO = true; re(); });
  if ($('#aAdd')) $('#aAdd').onclick = () => { d.itens.push(novaOc()); SUJO = true; re(); const c = $$('#auF .qcard'); c[c.length - 1].scrollIntoView({ behavior: 'smooth' }); };
  if (!pode) $$('#auF input,#auF textarea,#auF select').forEach(x => { x.disabled = !(sit && /\.status$/.test(x.dataset.o || '') && d.itens[+x.dataset.o.split('.')[0]].acao); });
  if ($('#aSit')) $('#aSit').onclick = async () => { if (patVelho()) return; const n = S.registros.find(x => x.id === d.id), dd = JSON.parse(JSON.stringify(n.dados)); d.itens.forEach((x, i) => { if (dd.itens[i] && dd.itens[i].acao) dd.itens[i].status = x.status; }); await salvarRegistro('auditoria', d.id, n.data, dd); SUJO = false; toast('Situação salva'); audLista(); };
  $('#aBack').onclick = $('#aBack0').onclick = () => sairTela(audLista);
  if ($('#aSave')) $('#aSave').onclick = async () => { if (await salvaAud()) { toast(navigator.onLine ? 'Rascunho salvo' : 'Salvo no aparelho. Será enviado quando houver internet.', 4000); re(); } };
  if ($('#aFim')) $('#aFim').onclick = async () => {
    const vazia = x => !x.local && !x.desc && !x.acao && !x.resp && !x.prazo && !x.foto; d.itens = d.itens.filter(x => !vazia(x));
    const falta = d.itens.map((x, i) => String(x.desc || '').trim() ? 0 : i + 1).filter(Boolean), semAcao = d.itens.map((x, i) => String(x.acao || '').trim() ? 0 : i + 1).filter(Boolean);
    if (falta.length) { re(); return toast('Descreva a não conformidade da(s) ocorrência(s) ' + falta.join(', ') + '.', 5000); }
    if (!d.itens.length && !(await confirma('Finalizar sem nenhuma ocorrência? O relatório vai informar que nada foi encontrado.', 'Finalizar'))) return re();
    if (semAcao.length && !(await confirma(`A(s) ocorrência(s) ${semAcao.join(', ')} está(ão) sem plano de ação e não vai(ão) para o plano da empresa. Finalizar assim mesmo?`, 'Finalizar'))) return re();
    if (!d.assin && !assImg(d.responsavel) && !(await confirma('O Olhar Seguro está sem a assinatura do responsável. Finalizar com o espaço em branco?', 'Finalizar'))) return re();
    if (!(await salvaAud(true))) return; toast('Olhar Seguro finalizado'); await pdfAud(AUD); re();
  };
  if ($('#aPdf')) $('#aPdf').onclick = () => pdfAud(d);
  if ($('#aDel')) $('#aDel').onclick = async () => { if (!(await confirma(`Excluir o Olhar Seguro de ${fmtD(d.data)}, da empresa ${nomeEmp(empresa(S.empresaId))}? As ações dele também saem do plano de ação.`, 'Excluir'))) return; await excluirRegistro(S.registros.find(x => x.id === d.id)); SUJO = false; toast('Olhar Seguro excluído'); audLista(); };
  window.scrollTo(0, 0);
}
async function salvaAud(finalizar) {
  const d = AUD;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) return toast('Informe a data do Olhar Seguro.'), false;
  d.id = d.id || 'aud-' + S.empresaId + '-' + uid(); busy(true, 'Salvando…');
  try {
    for (const x of d.itens) if (x.foto && !x.foto.chave && x.foto.src) x.foto.chave = await guardarMidia(x.foto.src.split(',')[1], 'image/jpeg', d.id);
    if (d.assin && d.assin.chave && d._antes && d.assin.porId !== S.user.id && conteudoAud(d) !== d._antes) { d.assin = null; toast('O conteúdo mudou depois de assinado por outra pessoa: o responsável precisa assinar de novo.', 7000); }
    if (finalizar && !d.assin) d.assin = assGuarda(d.responsavel);
    if (d.assin && !d.assin.chave && d.assin.src) d.assin.chave = await guardarMidia(d.assin.src.split(',')[1], 'image/png', d.id);
    d._antes = d.assin ? conteudoAud(d) : '';
    d.status = finalizar ? 'Finalizada' : d.status || 'Em andamento';
    await salvarRegistro('auditoria', d.id, d.data, { data: d.data, hora: d.hora || '', responsavel: d.responsavel, ...(d.acompanhante ? { acompanhante: d.acompanhante } : {}), comentarios: d.comentarios, status: d.status, ...(d.assin && d.assin.chave ? { assin: { chave: d.assin.chave, por: d.assin.por, porId: d.assin.porId, em: d.assin.em } } : {}),
      itens: d.itens.map(x => Object.assign({}, x, { foto: x.foto && x.foto.chave || '' })) });
    if (navigator.onLine) { busy(true, 'Enviando ao servidor…'); await esperarSync(); busy(false); }
  } finally { busy(false); }
  const s = S.registros.find(x => x.id === d.id);
  if (s) d._reg = { criadoPor: s.criadoPor, criadoPorId: s.criadoPorId, atualizadoPor: s.atualizadoPor, pendente: s._pendente };
  SUJO = false; return true;
}
/* relatório para o cliente, no padrão das inspeções */
function montaAud(d) {
  const e = empresa(S.empresaId) || {}, its = d.itens, br = t => esc(t).replace(/\n/g, '<br>'), q = n => its.filter(p => tagAc(p)[1] === n).length;
  const chip = p => { const t = tagAc(p); return `<span class="ich ${{ 's-ok': 'C', 's-nc': 'NC', 's-ab': 'AV' }[t[0]] || ''}">${t[1]}</span>`; };
  return `<div class="insp">${CSS_INSP}
  <div class="ih"><img src="img/logo-doc.png"><div style="flex:1"><div class="ik">Romseg · Segurança e Saúde do Trabalho</div><h1>Relatório de Segurança em Campo e Plano de Ação</h1></div></div>
  <div class="igrid"><div style="flex:2"><small>Empresa</small><b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `<div style="font-size:8pt;color:#5d6b66">CNPJ ${esc(e.cnpj)}</div>` : ''}</div>
   <div><small>${d.hora ? 'Data e horário' : 'Data'}</small><b>${fmtD(d.data)}${d.hora ? ' · ' + esc(d.hora) : ''}</b></div><div><small>Responsável</small><b>${esc(d.responsavel) || '—'}</b></div><div><small>Acompanhado por</small><b>${esc(d.acompanhante) || '—'}</b></div></div>
  <div class="igrid"><div><small>Ocorrências</small><b>${its.length}</b></div><div><small>Abertas</small><b>${q('Aberta')}</b></div><div><small>Em andamento</small><b>${q('Em andamento')}</b></div><div><small>Atrasadas</small><b>${q('Atrasada')}</b></div><div><small>Concluídas</small><b>${q('Concluída')}</b></div></div>
  <h2 style="margin-bottom:6px">Ocorrências e plano de ação</h2>
  ${its.map((x, i) => `<div class="ag pq">${x.foto && x.foto.src ? `<img src="${x.foto.src}">` : ''}<div><div class="agt"><b>${String(i + 1).padStart(2, '0')}${x.local ? ' · ' + esc(x.local) : ''}</b>${chip(x)}</div>
    <small>Não conformidade</small>${br(x.desc) || '—'}<small>Plano de ação</small>${br(x.acao) || '—'}
    <div class="agl"><div><small>Responsável</small>${esc(x.resp) || '—'}</div><div><small>Prazo</small>${fmtD(x.prazo) || '—'}</div></div></div></div>`).join('') || '<p>Nenhuma não conformidade foi encontrada neste Olhar Seguro.</p>'}
  ${d.comentarios ? `<div class="icom pq"><div class="ilbl">Comentários finais</div>${br(d.comentarios)}</div>` : ''}
  <div class="iass pq"><div style="flex:0 0 48%">${d.assin && d.assin.src ? sigImg(d.assin.src, true) : ''}<b style="color:#20352e">${esc(d.responsavel) || '&nbsp;'}</b><br>Responsável pelo Olhar Seguro</div></div>
  <div class="irod">Portal ROMSEG · Gestão Integrada de SST</div></div>`;
}
const pdfAud = d => pdfHtml(montaAud(d), 'Relatorio_de_Seguranca_em_Campo_' + (d.data || hoje()) + '_' + String(nomeEmp(empresa(S.empresaId))).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf');

/* ===================== AUDITORIA COMPORTAMENTAL =====================
   Mesmo modelo do Portal SMS. Lançada pela equipe da Romseg e pelo cliente (só na empresa dele). É daqui que saem os desvios dos
   indicadores: detectados = soma das quantidades; tratados = resolvidos na hora ou com a ação concluída.
   O desvio não resolvido na hora pede ação, responsável e prazo e entra no plano de ação integrado.
   Só quem criou (ou o administrador) altera o conteúdo; a situação das ações, qualquer pessoa com acesso à empresa. */
const COMP_CAT = { A: 'Reação das pessoas', B: 'Posição das pessoas', C: 'EPIs', D: 'Ferramentas e equipamentos', E: 'Procedimentos', F: 'Ordem, limpeza e arrumação' };
const COMP_ITENS = [['A1', 'Mudando de posições'], ['A2', 'Parando o serviço'], ['A3', 'Ajustando EPI'], ['A4', 'Adequando o serviço'],
  ['B1', 'Bater contra / ser atingido'], ['B2', 'Ficar preso'], ['B3', 'Risco de queda'], ['B4', 'Risco de queimadura'], ['B5', 'Risco de choque elétrico'], ['B6', 'Inalar contaminantes'], ['B7', 'Absorver contaminantes'], ['B8', 'Ingerir contaminantes'], ['B9', 'Postura inadequada'], ['B10', 'Esforço inadequado'],
  ['C1', 'Cabeça'], ['C2', 'Sistema respiratório'], ['C3', 'Olhos e rosto'], ['C4', 'Ouvidos'], ['C5', 'Mãos e braços'], ['C6', 'Tronco'], ['C7', 'Pés e pernas'],
  ['D1', 'Impróprias para o serviço'], ['D2', 'Usados incorretamente'], ['D3', 'Em condições inseguras'],
  ['E1', 'Inadequados'], ['E2', 'Não existem procedimentos escritos'], ['E3', 'Adequados e não seguidos'],
  ['F1', 'Local sujo'], ['F2', 'Local desorganizado'], ['F3', 'Local com vazamento e poluição ambiental']];
const compItem = c => (COMP_ITENS.find(x => x[0] === c) || ['', ''])[1], compCat = c => COMP_CAT[String(c || '')[0]] || '';
const compTrat = x => x.resolvido === 'Sim' || x.status === 'Concluída', compTot = d => (d.itens || []).reduce((a, x) => a + (+x.qtd || 0), 0);
const compVelho = () => { if (!(S.versaoServ && S.versaoServ < 23)) return false; toast(ehCliente() ? 'A auditoria comportamental ainda está sendo liberada. Tente mais tarde.' : 'Atualize antes o servidor (Código.gs, versão 23).', 6000); return true; };
/* desvios de um mês: das auditorias comportamentais; sem auditoria no mês, vale o que foi digitado no modelo antigo. null = não informado */
function desvMes(emp, mes, d) {
  const au = S.registros.filter(r => r.modulo === 'comportamental' && !r.excluido && r.empresa === emp && String(r.dados.data).slice(0, 7) === mes);
  if (au.length) { const l = au.flatMap(r => (r.dados.itens || []).map(x => ({ setor: r.dados.setor, categoria: compCat(x.cod), epi: x.cod[0] === 'C' ? compItem(x.cod) : '', qtd: +x.qtd || 0, ok: compTrat(x) })));
    return { n: au.length, pessoas: au.reduce((a, r) => a + (+r.dados.pessoas || 0), 0), l, tot: l.reduce((a, x) => a + x.qtd, 0), trat: l.reduce((a, x) => a + (x.ok ? x.qtd : 0), 0) }; }
  const l = (d && d.desvios) || [], velho = d && (d.semDesvios || l.length);
  return { n: 0, pessoas: 0, l, tot: velho ? totDesv(d) : null, trat: !velho ? null : d.semDesvios ? 0 : d.desvTratados === '' || d.desvTratados == null ? null : +d.desvTratados };
}
let CMP = null;
const novoDesv = () => ({ id: uid(), cod: '', qtd: '1', desc: '', resolvido: '', acao: '', resp: '', prazo: '', status: 'Aberta', foto: null });
const podeComp = () => !CMP.id || (ehCliente() ? (CMP._reg || {}).criadoPorId === S.user.id : podeEditar(CMP._reg || {}));
function compLista() {
  if (ehCliente()) { const m = S.user.empresas || []; if (!m.includes(S.empresaId)) S.empresaId = m.find(empresa) || m[0] || ''; }
  VIEW = compLista; SUJO = false; modAt('auditoria'); CMP = null; menu(ehCliente() ? 'auditoria' : 'empresa');
  const e = empresa(S.empresaId); $('#empTopo').textContent = nomeEmp(e);
  if (!e) { $('#view').innerHTML = '<div class="empty">Os dados da sua empresa ainda não chegaram a este aparelho. Conecte-se à internet e aguarde a sincronização.</div>'; return; }
  const regs = regsEmp('comportamental').sort((a, b) => (b.dados.data + (b.dados.hora || '')).localeCompare(a.dados.data + (a.dados.hora || '')) || (b.criado || '').localeCompare(a.criado || ''));
  const tot = regs.reduce((a, r) => a + compTot(r.dados), 0), its = regs.flatMap(r => r.dados.itens || []), trat = its.reduce((a, x) => a + (compTrat(x) ? +x.qtd || 0 : 0), 0), atr = its.filter(x => x.resolvido === 'Não' && atrasada(x)).length;
  $('#view').innerHTML = cabAud('comp') + `
   <div class="cards"><div class="card"><b>${regs.length}</b><span>Auditorias</span></div><div class="card"><b>${fmtN(regs.reduce((a, r) => a + (+r.dados.pessoas || 0), 0))}</b><span>Pessoas observadas</span></div>
    <div class="card"><b>${fmtN(tot)}</b><span>Desvios</span></div><div class="card ${atr ? 'alert' : ''}"><b>${tot ? Math.round(trat / tot * 100) + '%' : '—'}</b><span>Tratados${atr ? ` · ${atr} ${atr === 1 ? 'ação atrasada' : 'ações atrasadas'}` : ''}</span></div></div>
   <div class="toolbar"><div style="flex:1"></div><button class="pri" id="bNova">+ Nova auditoria</button></div>
   ${regs.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Data</th><th>Setor</th><th class="hide-m">Auditor</th><th class="hide-m">Pessoas</th><th>Desvios</th><th>PDF</th></tr></thead><tbody>
    ${regs.map(r => { const d = r.dados, n = compTot(d), ab = (d.itens || []).filter(x => !compTrat(x)).reduce((a, x) => a + (+x.qtd || 0), 0);
      return `<tr class="cl" data-id="${esc(r.id)}"><td style="white-space:nowrap">${fmtD(d.data)}${d.hora ? ` <span class="hint">${esc(d.hora)}</span>` : ''}${r._pendente ? ' <span class="tag s-na" title="Ainda não enviada ao servidor"><em class="i i-relogio"></em></span>' : ''}</td><td>${esc(d.setor)}</td><td class="hide-m">${esc(d.auditor) || '—'}</td><td class="hide-m">${fmtN(d.pessoas)}</td>
      <td>${n ? `${fmtN(n)} <span class="tag ${ab ? 's-ab' : 's-ok'}">${ab ? `${fmtN(ab)} a tratar` : 'Tratados'}</span>` : '<span class="tag s-ok">Sem desvio</span>'}</td><td><button class="sm" data-pdf="${esc(r.id)}" title="Baixar PDF" aria-label="Baixar PDF"><em class="i i-doc"></em></button></td></tr>`; }).join('')}
   </tbody></table></div>` : '<div class="empty">Nenhuma auditoria comportamental registrada para esta empresa.</div>'}`;
  ligaAud(compLista);
  $('#bNova').onclick = () => { if (!compVelho()) compForm(); };
  $$('tr[data-id]').forEach(tr => tr.onclick = () => compForm(tr.dataset.id));
  $$('[data-pdf]').forEach(b => b.onclick = async ev => { ev.stopPropagation(); pdfComp(await carregaComp(b.dataset.pdf)); });
  window.scrollTo(0, 0);
}
/* o que foi assinado: se outra pessoa mudar isto depois, a assinatura cai (a situação das ações não conta) */
const conteudoComp = d => JSON.stringify([d.data, d.hora || '', d.setor, String(d.pessoas), d.reconhecimento || '', d.condicao || '', d.obs || '', d.itens.map(x => [x.cod, String(x.qtd), x.desc, x.resolvido, x.acao || '', x.foto ? x.foto.chave || 'nova' : ''])]);
async function carregaComp(id) {
    const r = S.registros.find(x => x.id === id), d = JSON.parse(JSON.stringify(r.dados)); d.id = r.id; d.itens = d.itens || []; d._reg = { criadoPor: r.criadoPor, criadoPorId: r.criadoPorId, pendente: r._pendente };
    const ch = d.itens.map(x => x.foto).concat((d.assin || {}).chave).filter(Boolean); let m = {}; if (ch.length) { busy(true, 'Abrindo auditoria…'); try { m = await obterMidias(ch); } finally { busy(false); } }
    d.itens.forEach(x => { x.foto = x.foto ? { chave: x.foto, src: m[x.foto] || null } : null; }); if (d.assin) { d.assin.src = m[d.assin.chave] || null; d._antes = conteudoComp(d); } return d;
}
async function compForm(id) {
  VIEW = null;
  if (id) CMP = await carregaComp(id);
  else CMP = { id: '', data: hoje(), hora: new Date().toTimeString().slice(0, 5), auditor: S.user.nome, setor: '', pessoas: '', reconhecimento: '', condicao: '', obs: '', itens: [] };
  SUJO = false; renderComp();
}
function renderComp() {
  const d = CMP, reg = d._reg || {}, pode = podeComp(), sit = !pode && d.itens.some(x => x.resolvido === 'Não'), setores = [...new Set(regsEmp('comportamental').map(r => String(r.dados.setor || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const cp = (i, k, rot, cls, t) => `<div class="f ${cls}"><label>${rot}</label>${t === 'area' ? `<textarea data-o="${i}.${k}" rows="2">${esc(d.itens[i][k])}</textarea>` : `<input ${t === 'num' ? 'inputmode="numeric"' : t ? `type="${t}"` : ''} ${k === 'resp' ? LS_RESP : ''} data-o="${i}.${k}" value="${esc(d.itens[i][k])}">`}</div>`;
  $('#view').innerHTML = `<div id="cpF"><div class="ttl"><button id="aBack0"><em class="i i-volta"></em> Voltar</button><h2>Auditoria comportamental</h2>
   ${reg.criadoPor ? `<div class="hint">Criada por ${esc(reg.criadoPor)}${reg.pendente ? ' · <b>aguardando envio</b>' : ''}</div>` : ''}</div>
   <div class="sec"><h2>${esc(nomeEmp(empresa(S.empresaId)))}</h2><div class="in">
    <div class="f c6"><label>Data *</label><input type="date" data-k="data" value="${esc(d.data)}"></div><div class="f c6"><label>Horário</label><input type="time" data-k="hora" value="${esc(d.hora)}"></div>
    <div class="f c6"><label>Auditor *</label><input ${LS_RESP} data-k="auditor" value="${esc(d.auditor)}"></div>
    <div class="f c6"><label>Setor ou área auditada *</label><input data-k="setor" list="lsSet" autocomplete="off" value="${esc(d.setor)}"><datalist id="lsSet">${setores.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>
    <div class="f c6"><label>Nº de pessoas observadas *</label><input data-k="pessoas" inputmode="numeric" autocomplete="off" value="${esc(d.pessoas)}"></div></div></div>
   <div class="grp">Desvios observados</div>
   ${d.itens.length ? '' : `<p class="hint" style="margin-top:-6px">${pode ? 'Se nenhum desvio foi observado, é só salvar assim.' : 'Nenhum desvio observado.'}</p>`}
   ${d.itens.map((x, i) => `<div class="qcard"><div class="ocab"><b>Desvio ${i + 1}</b>${pode ? `<button type="button" class="sm dan" data-rmo="${i}">Remover</button>` : ''}</div>
    <div class="ocor"><div class="ofoto">${x.foto ? `${x.foto.src ? `<img src="${x.foto.src}" alt="Foto do desvio ${i + 1}">` : '<span class="hint">Foto indisponível sem internet</span>'}${pode ? `<button type="button" class="sm dan" data-rmf="${i}">Remover foto</button>` : ''}`
      : pode ? `<label class="btn"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-ft="${i}" hidden></label><label class="btn"><em class="i i-imagem"></em> Galeria<input type="file" accept="image/*" data-ft="${i}" hidden></label><span class="hint">Opcional · 1 foto</span>` : '<span class="hint">Sem foto</span>'}</div>
     <div class="in"><div class="f c8"><label>O que foi observado *</label><select data-o="${i}.cod"><option value="">Escolha</option>${Object.keys(COMP_CAT).map(c => `<optgroup label="${c}. ${COMP_CAT[c]}">${COMP_ITENS.filter(y => y[0][0] === c).map(y => `<option value="${y[0]}" ${x.cod === y[0] ? 'selected' : ''}>${y[0]} – ${y[1]}</option>`).join('')}</optgroup>`).join('')}</select></div>${cp(i, 'qtd', 'Quantidade *', 'c4', 'num')}
      ${cp(i, 'desc', 'Descrição do desvio *', 'c12', 'area')}
      <div class="f c12"><label>Resolvido no momento? *</label><div class="opts">${['Sim', 'Não'].map(v => `<label><input type="radio" name="rs${i}" data-rs="${i}" value="${v}" ${x.resolvido === v ? 'checked' : ''}>${v}</label>`).join('')}</div></div>
      ${x.resolvido === 'Não' ? `${cp(i, 'acao', 'Ação ou recomendação *', 'c12', 'area')}${cp(i, 'resp', 'Responsável *', 'c4')}${cp(i, 'prazo', 'Prazo *', 'c4', 'date')}<div class="f c4"><label>Situação</label><select data-o="${i}.status">${ST_PLANO.map(t => `<option ${x.status === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>` : ''}</div></div></div>`).join('')}
   ${pode ? '<button type="button" id="aAdd">+ Adicionar desvio</button>' : ''}
   <div class="sec" style="margin-top:24px"><h2>Comentários</h2><div class="in">${[['reconhecimento', 'Reconhecimento de trabalho seguro'], ['condicao', 'Condição insegura'], ['obs', 'Observações']].map(([k, l]) => `<div class="f c12"><label>${l}</label><textarea data-k="${k}" rows="2">${esc(d[k])}</textarea></div>`).join('')}</div></div>
   <div class="sec"><h2>Assinatura do auditor</h2><div class="in"><div class="c12" id="aAs"></div></div></div>
   <div class="formbar">${d.id && podeExcAud(S.registros.find(x => x.id === d.id)) ? '<button class="dan" id="aDel">Excluir</button>' : ''}<div style="flex:1"></div><button id="aBack">Voltar</button>${pode ? '<button id="aPdf">Salvar e gerar PDF</button>' : '<button id="aPdf">Gerar PDF</button>'}${pode ? '<button class="pri" id="aSave">Salvar</button>' : sit ? '<button class="pri" id="aSave">Salvar situação</button>' : ''}</div></div>`;
  const re = () => { const y = window.scrollY; renderComp(); window.scrollTo(0, y); };
  $$('#cpF [data-k]').forEach(el => el.oninput = () => { d[el.dataset.k] = el.value; SUJO = true; });
  quadroAss(d, 'auditor', pode); { const au = $('#cpF [data-k=auditor]'); au.addEventListener('input', () => { if ($('#aAn')) $('#aAn').textContent = d.auditor; });
    au.onchange = () => { if (d.assin && !mesmoNome(d.assin.por, d.auditor)) { d.assin = null; toast('O auditor mudou: é preciso assinar de novo.', 5000); } quadroAss(d, 'auditor', pode); }; }
  $$('#cpF [data-o]').forEach(el => el.oninput = el.onchange = () => { const [i, k] = el.dataset.o.split('.'); d.itens[+i][k] = el.value; SUJO = true; });
  $$('#cpF [data-rs]').forEach(el => el.onchange = () => { d.itens[+el.dataset.rs].resolvido = el.value; SUJO = true; re(); });
  $$('#cpF [data-ft]').forEach(el => el.onchange = async () => { const f = el.files[0]; el.value = ''; if (!f) return; busy(true, 'Preparando foto…');
    try { d.itens[+el.dataset.ft].foto = { chave: '', src: 'data:image/jpeg;base64,' + await prepararFoto(f) }; SUJO = true; re(); } catch (x) { toast(x.message, 5000); } finally { busy(false); } });
  $$('#cpF [data-rmf]').forEach(b => b.onclick = () => { d.itens[+b.dataset.rmf].foto = null; SUJO = true; re(); });
  $$('#cpF [data-rmo]').forEach(b => b.onclick = async () => { const x = d.itens[+b.dataset.rmo]; if ((x.cod || x.desc || x.foto) && !(await confirma('Remover este desvio da auditoria?', 'Remover'))) return; d.itens.splice(+b.dataset.rmo, 1); SUJO = true; re(); });
  if ($('#aAdd')) $('#aAdd').onclick = () => { d.itens.push(novoDesv()); SUJO = true; re(); const c = $$('#cpF .qcard'); c[c.length - 1].scrollIntoView({ behavior: 'smooth' }); };
  if (!pode) $$('#cpF input,#cpF textarea,#cpF select').forEach(x => { x.disabled = !(sit && /\.status$/.test(x.dataset.o || '')); });
  $('#aBack').onclick = $('#aBack0').onclick = () => sairTela(compLista);
  if ($('#aSave')) $('#aSave').onclick = async () => { if (await salvaComp()) compLista(); };
  $('#aPdf').onclick = async () => { if ((pode || SUJO) && !(await salvaComp())) return; await pdfComp(d); compForm(d.id); };
  if ($('#aDel')) $('#aDel').onclick = async () => { if (!(await confirma(`Excluir a auditoria de ${fmtD(d.data)}, da empresa ${nomeEmp(empresa(S.empresaId))}? Os desvios dela saem dos indicadores e as ações saem do plano de ação.`, 'Excluir'))) return; await excluirRegistro(S.registros.find(x => x.id === d.id)); SUJO = false; toast('Auditoria excluída'); compLista(); };
  window.scrollTo(0, 0);
}
/* relatório da auditoria comportamental, no padrão do Olhar Seguro */
function montaComp(d) {
  const e = empresa(S.empresaId) || {}, its = d.itens, br = t => esc(t).replace(/\n/g, '<br>'), q = f => its.filter(f).reduce((a, x) => a + (+x.qtd || 0), 0), tot = compTot(d), trat = q(compTrat);
  const chip = x => compTrat(x) ? '<span class="ich C">Tratado</span>' : atrasada(x) ? '<span class="ich NC">Atrasado</span>' : `<span class="ich AV">${x.status === 'Em andamento' ? 'Em andamento' : 'A tratar'}</span>`, cats = Object.keys(COMP_CAT).map(c => [COMP_CAT[c], q(x => String(x.cod)[0] === c)]).filter(x => x[1]).sort((a, b) => b[1] - a[1]), mx = Math.max(1, ...cats.map(x => x[1]));
  const com = [['Reconhecimento de trabalho seguro', d.reconhecimento], ['Condição insegura', d.condicao], ['Observações', d.obs]].filter(x => String(x[1] || '').trim());
  return `<div class="insp">${CSS_INSP}
  <div class="ih"><img src="img/logo-doc.png"><div style="flex:1"><div class="ik">Romseg · Segurança e Saúde do Trabalho</div><h1>Relatório de auditoria comportamental</h1></div></div>
  <div class="igrid"><div style="flex:2"><small>Empresa</small><b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `<div style="font-size:8pt;color:#5d6b66">CNPJ ${esc(e.cnpj)}</div>` : ''}</div>
   <div><small>${d.hora ? 'Data e horário' : 'Data'}</small><b>${fmtD(d.data)}${d.hora ? ' · ' + esc(d.hora) : ''}</b></div><div><small>Setor ou área</small><b>${esc(d.setor)}</b></div><div><small>Auditor</small><b>${esc(d.auditor)}</b></div></div>
  <div class="igrid"><div><small>Pessoas observadas</small><b>${fmtN(d.pessoas)}</b></div><div><small>Desvios</small><b>${fmtN(tot)}</b></div><div><small>Tratados</small><b>${fmtN(trat)}</b></div><div><small>A tratar</small><b>${fmtN(tot - trat)}</b></div></div>
  ${cats.length > 1 ? `<div class="pq"><h2 style="margin-bottom:6px">Desvios por categoria</h2>${cats.map(([t, n]) => `<div style="display:flex;align-items:center;gap:10px;margin-bottom:5px"><div style="width:210px">${t}</div><div style="flex:1"><div style="height:10px;border-radius:5px;background:#007f68;width:${(n / mx * 100).toFixed(1)}%"></div></div><b style="width:28px;text-align:right">${n}</b></div>`).join('')}</div>` : ''}
  <h2 style="margin:16px 0 6px">Desvios observados</h2>
  ${its.map((x, i) => `<div class="ag pq">${x.foto && x.foto.src ? `<img src="${x.foto.src}">` : ''}<div><div class="agt"><b>${String(i + 1).padStart(2, '0')} · ${esc(compCat(x.cod))}: ${esc(compItem(x.cod))}</b>${chip(x)}</div>
    <small>Desvio${+x.qtd > 1 ? ` (${x.qtd} ocorrências)` : ''}</small>${br(x.desc) || '—'}<small>${x.resolvido === 'Sim' ? 'Tratamento' : 'Ação ou recomendação'}</small>${x.resolvido === 'Sim' ? 'Resolvido no momento da auditoria.' : br(x.acao) || '—'}
    ${x.resolvido === 'Sim' ? '' : `<div class="agl"><div><small>Responsável</small>${esc(x.resp) || '—'}</div><div><small>Prazo</small>${fmtD(x.prazo) || '—'}</div><div><small>Situação</small>${esc(x.status || 'Aberta')}</div></div>`}</div></div>`).join('') || '<p>Nenhum desvio foi observado nesta auditoria.</p>'}
  ${com.map(([t, v]) => `<div class="icom pq"><div class="ilbl">${t}</div>${br(v)}</div>`).join('')}
  <div class="iass pq"><div style="flex:0 0 48%">${d.assin && d.assin.src ? sigImg(d.assin.src, true) : ''}<b style="color:#20352e">${esc(d.auditor) || '&nbsp;'}</b><br>Auditor</div></div>
  <div class="irod">Portal ROMSEG · Gestão Integrada de SST</div></div>`;
}
const pdfComp = d => pdfHtml(montaComp(d), 'Auditoria_comportamental_' + d.data + '_' + String(nomeEmp(empresa(S.empresaId))).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf');
/* servidor anterior ao 26 só aceita JPG do cliente: põe a assinatura em fundo branco */
const assJpeg = src => new Promise((ok, no) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); ok(c.toDataURL('image/jpeg', .9)); }; im.onerror = () => no(Error('Não foi possível guardar a assinatura.')); im.src = src; });
async function salvaComp() {
  const d = CMP, no = t => (toast(t, 5000), false), vz = v => !String(v == null ? '' : v).trim(), int = v => /^[1-9]\d{0,4}$/.test(String(v).trim()); if (compVelho()) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) return no('Informe a data da auditoria.');
  if (d.data > hoje() && !ehTeste()) return no('A data da auditoria não pode ser futura.');
  if (vz(d.auditor)) return no('Informe o auditor.'); if (vz(d.setor)) return no('Informe o setor ou a área auditada.');
  if (!int(d.pessoas)) return no('Informe o número de pessoas observadas.');
  for (let i = 0; i < d.itens.length; i++) { const x = d.itens[i], n = `do desvio ${i + 1}`;
    if (!x.cod) return no(`Escolha o que foi observado, no desvio ${i + 1}.`); if (!int(x.qtd)) return no(`Confira a quantidade ${n}.`); if (vz(x.desc)) return no(`Preencha a descrição ${n}.`);
    if (!x.resolvido) return no(`Informe se o desvio ${i + 1} foi resolvido no momento.`);
    if (x.resolvido === 'Não' && (vz(x.acao) || vz(x.resp) || !x.prazo)) return no(`Informe a ação, o responsável e o prazo ${n}.`); }
  if (!d.id && !d.itens.length && !(await confirma('Salvar sem nenhum desvio? Nos indicadores, conta como auditoria sem desvio.', 'Salvar'))) return false;
  const id = d.id || 'cmp-' + S.empresaId + '-' + uid(); busy(true, 'Salvando…');
  try {
    for (const x of d.itens) if (x.foto && !x.foto.chave && x.foto.src) x.foto.chave = await guardarMidia(x.foto.src.split(',')[1], 'image/jpeg', id);
    if (d.assin && d.assin.chave && d._antes && d.assin.porId !== S.user.id && conteudoComp(d) !== d._antes) { d.assin = null; toast('O conteúdo mudou depois de assinado por outra pessoa: o auditor precisa assinar de novo.', 7000); }
    if (!d.assin) d.assin = assGuarda(d.auditor);
    if (d.assin && !d.assin.chave && d.assin.src) { let a = d.assin.src, mi = 'image/png'; if (ehCliente() && S.versaoServ && S.versaoServ < 26) { a = await assJpeg(a); mi = 'image/jpeg'; } d.assin.chave = await guardarMidia(a.split(',')[1], mi, id); }
    const t = v => String(v || '').trim(), as = d.assin && d.assin.chave ? { assin: { chave: d.assin.chave, por: d.assin.por, porId: d.assin.porId, em: d.assin.em } } : {};
    // resolvido na hora não leva ação: só vai para o plano o que ficou por tratar
    await salvarRegistro('comportamental', id, d.data, { data: d.data, hora: d.hora || '', auditor: t(d.auditor), setor: t(d.setor), pessoas: +d.pessoas, reconhecimento: t(d.reconhecimento), condicao: t(d.condicao), obs: t(d.obs), ...as,
      itens: d.itens.map(x => { const nv = x.resolvido === 'Não', o = { id: x.id, cod: x.cod, qtd: +x.qtd, desc: t(x.desc), resolvido: x.resolvido, acao: nv ? t(x.acao) : '', resp: nv ? t(x.resp) : '', prazo: nv ? x.prazo : '', status: nv ? x.status : '', foto: x.foto && x.foto.chave || '' }; if (nv && x.feitaEm) o.feitaEm = x.feitaEm; return o; }) });
    d.id = id; if (navigator.onLine) await esperarSync();
  } finally { busy(false); }
  const erro = S.fila.find(f => f.erro && f.obj && f.obj.id === id); SUJO = false;
  toast(erro ? 'Não foi possível enviar: ' + erro.erro : navigator.onLine ? 'Auditoria salva' : 'Salva no aparelho. Será enviada quando houver internet.', 5000); return true;
}

/* ===================== EXTINTORES E HIDRANTES =====================
   Opcional: só aparece para o cliente, e só gera aviso, na empresa que tem equipamento cadastrado (o primeiro é cadastrado pela equipe).
   Um registro por equipamento (ext-<empresa>-…) e um por pessoa e mês com as inspeções dela (exi-<empresa>-<AAAA-MM>-<usuário>),
   para a planilha não crescer uma linha por extintor. Inspeção mensal. */
const EXT_TIPOS = { AP: 'Água pressurizada', ABC: 'Pó químico ABC', BC: 'Pó químico BC', CO2: 'Gás carbônico (CO2)', EM: 'Espuma mecânica' };
const EXT_ITENS = ['Lacre', 'Pesagem', 'Difusor', 'Gatilho', 'Manômetro', 'Pintura', 'Sinalização e acesso desobstruído'];
const HID_ITENS = ['Vidro', 'Placa refletiva', 'Placa de identificação', 'Caixa'];
const HID_MAT = [['mang15', 'Mangueira 1.1/2"'], ['mang25', 'Mangueira 2.1/2"'], ['chave', 'Chave de mangueira'], ['redutor', 'Redutor'], ['esguicho', 'Esguicho']];
const EXT_LOCAL = ['Sim', 'Retirado para recarga', 'Não localizado'], EXT_AVISO = 30;   // dias de antecedência do aviso de recarga e teste
const extVelho = () => { if (!(S.versaoServ && S.versaoServ < 24)) return false; toast(ehCliente() ? 'O controle de extintores ainda está sendo liberado. Tente mais tarde.' : 'Atualize antes o servidor (Código.gs, versão 24).', 6000); return true; };
const ehHid = d => d.te === 'Hidrante', extNome = d => `${ehHid(d) ? 'Hidrante' : 'Extintor'} ${d.numero}`, extChave = v => String(v || '').trim().toUpperCase().replace(/\s+/g, '');
const extRegs = (emp, k) => S.registros.filter(r => r.modulo === 'extintor' && !r.excluido && r.empresa === emp && r.dados.k === k);
const extUsa = emp => extRegs(emp, 'equip').some(r => !r.dados.baixado);
/* inspeções da empresa, uma por equipamento e por vez, da mais nova para a mais antiga */
const extInsps = emp => extRegs(emp, 'insp').flatMap(r => (r.dados.itens || []).map((x, i) => ({ r, i, x }))).sort((a, b) => b.x.data.localeCompare(a.x.data) || (b.r.atualizado || '').localeCompare(a.r.atualizado || ''));
const extNC = x => x.nl === 'Não localizado' || (x.nc || []).length > 0 || (x.falta || []).length > 0, extAb = x => extNC(x) && x.resolvido === 'Não' && x.status !== 'Concluída';
const extProbl = x => [x.nl === 'Não localizado' ? 'Não localizado' : '', ...(x.nc || []), ...(x.falta || []).map(f => 'Falta: ' + f)].filter(Boolean).join(', ');
const extVenc = d => (ehHid(d) ? [['Teste das mangueiras', d.vMang]] : [['Recarga', d.vRec], ['Teste hidrostático', d.vTeste]]).filter(y => y[1]).map(([t, v]) => ({ t, v, st: v < hoje() ? 'venc' : difDias(hoje(), v) <= EXT_AVISO ? 'av' : '' })).sort((a, b) => a.v.localeCompare(b.v));
function extLinhas(emp) {
  const l = extInsps(emp), ult = {}, ab = {}; l.forEach(y => { const k = y.x.eq; if (!ult[k]) ult[k] = y; if (extAb(y.x)) ab[k] = 1; });
  return extRegs(emp, 'equip').map(r => { const d = r.dados, v = extVenc(d), u = ult[r.id]; return { r, d, v, u, venc: !d.baixado && v.some(y => y.st === 'venc'), av: !d.baixado && v.some(y => y.st === 'av'), feita: !!u && u.x.data.slice(0, 7) >= hoje().slice(0, 7), ab: !!ab[r.id] }; })
    .sort((a, b) => ehHid(a.d) - ehHid(b.d) || String(a.d.local).localeCompare(b.d.local, 'pt-BR', { numeric: true }) || String(a.d.numero).localeCompare(b.d.numero, 'pt-BR', { numeric: true }));
}
const extTagV = v => v.length ? v.map(y => `<div style="white-space:nowrap"><span class="hint">${y.t}</span> ${fmtD(y.v)}${y.st ? ` <span class="tag ${y.st === 'venc' ? 's-nc' : 's-ab'}">${y.st === 'venc' ? 'Vencido' : 'A vencer'}</span>` : ''}</div>`).join('') : '<span class="hint">sem data</span>';
const extTagI = y => !y ? '' : y.x.nl === 'Retirado para recarga' ? '<span class="tag s-ab">Retirado para recarga</span>' : !extNC(y.x) ? '<span class="tag s-ok">Conforme</span>' : extAb(y.x) ? '<span class="tag s-nc">Não conforme</span>' : '<span class="tag s-ok">Corrigido</span>';
let XF = '', XQ = '';
function extLista() {
  if (ehCliente()) { const m = S.user.empresas || []; if (!m.includes(S.empresaId) || !extUsa(S.empresaId)) S.empresaId = m.find(x => empresa(x) && extUsa(x)) || S.empresaId; if (!extUsa(S.empresaId)) return indLista(); }
  VIEW = extLista; SUJO = false; modAt('extintor'); menu(ehCliente() ? 'extintor' : 'empresa');
  const e = empresa(S.empresaId), minhas = (S.user.empresas || []).map(empresa).filter(x => x && extUsa(x.id)); $('#empTopo').textContent = nomeEmp(e);
  const todas = extLinhas(S.empresaId), at = todas.filter(x => !x.d.baixado), q = norm(XQ), mm = mesExt(hoje().slice(0, 7)).split(' ')[0].toLowerCase();
  const F = { '': ['Todos', x => !x.d.baixado], falta: [`Falta inspecionar em ${mm}`, x => !x.d.baixado && !x.feita], venc: ['Vencidos ou a vencer', x => x.venc || x.av], nc: ['Com não conformidade', x => !x.d.baixado && x.ab], bx: ['Baixados', x => x.d.baixado] };
  const l = todas.filter(F[XF][1]).filter(x => !q || norm([x.d.numero, x.d.local, x.d.tipo, EXT_TIPOS[x.d.tipo], x.d.te].join(' ')).includes(q)), n = f => at.filter(f).length, card = (k, v, t, a) => `<button class="card ${a ? 'alert' : ''}" data-xf="${k}" aria-pressed="${XF === k}"><b>${v}</b><span>${t}</span></button>`;
  $('#view').innerHTML = (ehCliente() ? `<div class="cab"><div><small>${esc(nomeEmp(e))}</small><h1>Extintores e hidrantes</h1></div></div>` : topo('Extintores e hidrantes')) + `
   ${todas.length ? `<div class="cards">${card('', at.length, 'Equipamentos')}${card('falta', `${n(x => x.feita)} de ${at.length}`, `Inspecionados em ${mm}`)}${card('venc', n(x => x.venc), `Vencidos${n(x => x.av && !x.venc) ? ` · ${n(x => x.av && !x.venc)} a vencer` : ''}`, n(x => x.venc))}${card('nc', n(x => x.ab), 'Com não conformidade', n(x => x.ab))}</div>` : ''}
   <div class="toolbar">${ehCliente() && minhas.length > 1 ? `<select id="iE" aria-label="Empresa">${minhas.map(x => `<option value="${esc(x.id)}" ${x.id === S.empresaId ? 'selected' : ''}>${esc(nomeEmp(x))}</option>`).join('')}</select>` : ''}
    ${todas.length ? `<select id="xF" aria-label="Filtro">${Object.keys(F).map(k => `<option value="${k}" ${XF === k ? 'selected' : ''}>${F[k][0]}</option>`).join('')}</select><input id="xQ" placeholder="Buscar número ou local…" value="${esc(XQ)}">` : ''}<div style="flex:1"></div>${extInsps(S.empresaId).length ? '<button id="xR">Relatório do mês</button>' : ''}<button class="pri" id="xN">+ Cadastrar</button></div>
   ${l.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Equipamento</th><th>Local</th><th class="hide-m">Validade</th><th>Inspeção de ${mm}</th></tr></thead><tbody>${l.map(x => `<tr class="cl" data-id="${esc(x.r.id)}"><td><b>${esc(extNome(x.d))}</b>${x.r._pendente ? ' <span class="tag s-na" title="Ainda não enviado ao servidor"><em class="i i-relogio"></em></span>' : ''}<br><span class="hint">${ehHid(x.d) ? 'Abrigo' : esc([x.d.tipo, x.d.cap].filter(Boolean).join(' · '))}</span></td><td>${esc(x.d.local)}${x.venc ? '<br><span class="tag s-nc so-cel">Vencido</span>' : ''}</td><td class="hide-m">${extTagV(x.v)}</td><td>${x.d.baixado ? '<span class="tag s-na">Baixado</span>' : x.feita ? `${extTagI(x.u)} <span class="hint">${fmtD(x.u.x.data).slice(0, 5)}</span>` : `<button class="sm" data-ins="${esc(x.r.id)}">Inspecionar</button>`}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${todas.length ? 'Nenhum equipamento neste filtro.' : 'Esta empresa não tem extintor nem hidrante cadastrado.<br>O controle é opcional: se ela não tiver, é só deixar assim, e o cliente não vê este menu.'}</div>`}`;
  if (!ehCliente()) ligaVolta();
  if ($('#iE')) $('#iE').onchange = ev => { S.empresaId = ev.target.value; kv.set('empresa', S.empresaId); extLista(); };
  $$('[data-xf]').forEach(b => b.onclick = () => { XF = b.dataset.xf; extLista(); });
  if ($('#xF')) { $('#xF').onchange = ev => { XF = ev.target.value; extLista(); }; $('#xQ').oninput = ev => { XQ = ev.target.value; const p = ev.target.selectionStart; extLista(); $('#xQ').focus(); $('#xQ').setSelectionRange(p, p); }; }
  $('#xN').onclick = () => { if (!extVelho()) extEquip(); }; if ($('#xR')) $('#xR').onclick = extRelatorio;
  $$('[data-ins]').forEach(b => b.onclick = ev => { ev.stopPropagation(); extInsp(b.dataset.ins); });
  $$('tr[data-id]').forEach(tr => tr.onclick = () => extFicha(tr.dataset.id));
}
/* cadastro do extintor ou do abrigo de hidrante */
function extEquip(id, base) {
  VIEW = null; SUJO = false;
  const r = id && S.registros.find(x => x.id === id), d = r ? r.dados : Object.assign({ te: 'Extintor', numero: '', tipo: '', cap: '', local: '', vRec: '', vTeste: '', vMang: '', pad: {}, obs: '' }, base);
  $('#view').innerHTML = topo(r ? 'Editar cadastro' : 'Cadastrar equipamento') + `<form id="fX"><div class="sec"><h2>${esc(nomeEmp(empresa(S.empresaId)))}</h2><div class="in">
   <div class="f c12"><label>Equipamento</label><div class="opts">${['Extintor', 'Hidrante'].map(t => `<label><input type="radio" name="te" value="${t}" ${d.te === t ? 'checked' : ''} ${r ? 'disabled' : ''}>${t}</label>`).join('')}</div></div>
   <div class="f c4"><label id="xLn"></label><input name="numero" value="${esc(d.numero)}" autocomplete="off"></div><div class="f c8"><label>Local *</label><input name="local" value="${esc(d.local)}" placeholder="Ex.: Loja, ao lado do caixa"></div>
   <div class="f c4" data-so="Extintor"><label>Tipo *</label><select name="tipo"><option value="">Escolha</option>${Object.keys(EXT_TIPOS).map(t => `<option value="${t}" ${d.tipo === t ? 'selected' : ''}>${t} – ${EXT_TIPOS[t]}</option>`).join('')}</select></div>
   <div class="f c4" data-so="Extintor"><label>Capacidade</label><input name="cap" value="${esc(d.cap)}" placeholder="Ex.: 6 kg ou 10 L"></div><div class="c4 hide-m" data-so="Extintor"></div>
   <div class="f c4" data-so="Extintor"><label>Vencimento da recarga</label><input type="date" name="vRec" value="${esc(d.vRec)}"></div><div class="f c4" data-so="Extintor"><label>Vencimento do teste hidrostático</label><input type="date" name="vTeste" value="${esc(d.vTeste)}"></div>
   <div class="f c4" data-so="Hidrante"><label>Vencimento do teste das mangueiras</label><input type="date" name="vMang" value="${esc(d.vMang)}"></div>
   <div class="c12" data-so="Hidrante"><label>O que deve ter no abrigo (quantidade; em branco = não tem)</label><div class="in" style="padding:8px 0 0">${HID_MAT.map(([k, t]) => `<div class="f c4"><label>${esc(t)}</label><input inputmode="numeric" data-pad="${k}" value="${esc((d.pad || {})[k])}"></div>`).join('')}</div></div>
   <div class="f c12"><label>Observações</label><textarea name="obs" rows="2">${esc(d.obs)}</textarea></div>
   ${r ? `<div class="f c12"><div class="opts"><label><input type="checkbox" name="baixado" ${d.baixado ? 'checked' : ''}>Baixado: não é mais usado nesta empresa</label></div></div>` : ''}</div></div>
   <div class="formbar">${r && perm().excluir ? '<button type="button" class="dan" id="xD">Excluir</button>' : ''}<div style="flex:1"></div><button type="button" id="xV">Voltar</button>${r ? '' : '<button type="button" id="xO">Salvar e cadastrar outro</button>'}<button class="pri">Salvar</button></div></form>`;
  const f = $('#fX'), te = () => r ? d.te : f.te.value, volta = () => r ? extFicha(id) : extLista();
  const mostra = () => { $$('[data-so]').forEach(x => x.hidden = x.dataset.so !== te()); $('#xLn').textContent = te() === 'Hidrante' ? 'Identificação do abrigo *' : 'Nº do cilindro *'; };
  mostra(); f.oninput = () => { SUJO = true; }; $$('[name=te]').forEach(x => x.onchange = mostra); ligaVolta(volta); $('#xV').onclick = () => sairTela(volta);
  const grava = async outro => {
    if (extVelho()) return; const t = te(), hid = t === 'Hidrante', v = k => f[k].value.trim(), pad = {};
    const o = { k: 'equip', te: t, numero: v('numero').toUpperCase(), local: v('local'), obs: v('obs') };
    if (!o.numero) return toast(hid ? 'Informe a identificação do abrigo.' : 'Informe o número do cilindro.'); if (!o.local) return toast('Informe o local.');
    if (hid) { for (const x of $$('[data-pad]')) { const n = x.value.trim(); if (!n || n === '0') continue; if (!/^\d{1,2}$/.test(n)) return toast('Confira as quantidades do abrigo.'); pad[x.dataset.pad] = +n; } o.pad = pad; o.vMang = v('vMang'); }
    else { if (!v('tipo')) return toast('Escolha o tipo do extintor.'); Object.assign(o, { tipo: v('tipo'), cap: v('cap'), vRec: v('vRec'), vTeste: v('vTeste') }); }
    if (r && f.baixado.checked) o.baixado = true;
    const dup = !o.baixado && extRegs(S.empresaId, 'equip').find(x => x.id !== id && !x.dados.baixado && x.dados.te === t && extChave(x.dados.numero) === extChave(o.numero)); if (dup) return toast(`Já existe ${extNome(dup.dados)} em ${dup.dados.local}.`, 5000);
    await salvarRegistro('extintor', id || 'ext-' + S.empresaId + '-' + uid(), r ? r.data : hoje(), o); SUJO = false; toast('Equipamento salvo');
    outro ? extEquip('', { te: t, tipo: o.tipo, cap: o.cap, vRec: o.vRec, pad }) : volta();
  };
  f.onsubmit = ev => { ev.preventDefault(); grava(); }; if ($('#xO')) $('#xO').onclick = () => grava(true);
  if ($('#xD')) $('#xD').onclick = async () => { if (!(await confirma('Excluir este equipamento? Se ele só deixou de ser usado, marque como baixado, para manter o histórico.', 'Excluir'))) return; await excluirRegistro(r); SUJO = false; toast('Equipamento excluído'); extLista(); };
  window.scrollTo(0, 0);
}
function extFicha(id) {
  const r = S.registros.find(x => x.id === id && !x.excluido); if (!r) return extLista(); VIEW = () => extFicha(id); SUJO = false;
  const d = r.dados, h = extInsps(r.empresa).filter(y => y.x.eq === id), pad = HID_MAT.filter(m => (d.pad || {})[m[0]]).map(m => `${d.pad[m[0]]} ${m[1]}`).join(' · ');
  $('#view').innerHTML = topo(extNome(d)) + `<div class="sec"><h2>${esc(d.local)}${d.baixado ? ' <span class="tag s-na">Baixado</span>' : ''}</h2><div class="in"><div class="c6">${ehHid(d) ? `<p style="margin:0">${esc(pad) || '<span class="hint">Material do abrigo não informado</span>'}</p>` : `<p style="margin:0"><b>${esc(EXT_TIPOS[d.tipo] || d.tipo)}</b>${d.cap ? ' · ' + esc(d.cap) : ''}</p>`}${d.obs ? `<p class="hint" style="margin:6px 0 0">${esc(d.obs)}</p>` : ''}</div><div class="c6">${extTagV(extVenc(d))}</div>
   <div class="c12 cbtns"><button id="xE">Editar cadastro</button>${d.baixado ? '' : '<button class="pri" id="xI">Inspecionar</button>'}</div></div></div>
   <div class="grp">Inspeções</div>${h.length ? `<table class="list"><thead><tr><th>Data</th><th class="hide-m">Inspetor</th><th>Resultado</th></tr></thead><tbody>${h.map((y, i) => `<tr class="cl" data-h="${i}"><td style="white-space:nowrap">${fmtD(y.x.data)}</td><td class="hide-m">${esc(y.x.por)}</td><td>${extTagI(y)}${extProbl(y.x) ? `<br><span class="hint">${esc(extProbl(y.x))}</span>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Ainda não foi inspecionado pelo portal.</div>'}`;
  ligaVolta(extLista); $('#xE').onclick = () => extEquip(id); if ($('#xI')) $('#xI').onclick = () => extInsp(id);
  $$('[data-h]').forEach(tr => tr.onclick = () => { const y = h[+tr.dataset.h]; extInsp(id, y.r.id, y.x.id); }); window.scrollTo(0, 0);
}
/* inspeção de um equipamento. Quem não fez a inspeção só muda a situação da ação */
async function extInsp(eqId, regId, itId) {
  if (extVelho()) return; VIEW = null; SUJO = false;
  const eq = S.registros.find(x => x.id === eqId), reg = regId && S.registros.find(x => x.id === regId), org = reg && reg.dados.itens.find(x => x.id === itId); if (!org && (!eq || eq.excluido)) return extLista();
  const E = org ? { te: org.te, numero: org.numero, local: org.local, pad: org.pad || {} } : eq.dados, hid = ehHid(E), x = org ? JSON.parse(JSON.stringify(org)) : { id: uid(), eq: eqId, data: hoje(), por: S.user.nome, nl: 'Sim', nc: [], na: [], mat: {}, obs: '', resolvido: '', acao: '', resp: '', prazo: '', status: 'Aberta', foto: '' };
  const pode = !org || (ehCliente() ? reg.criadoPorId === S.user.id : podeEditar(reg)), IT = hid ? HID_ITENS : EXT_ITENS, rs = {}; if (org) IT.forEach(t => rs[t] = x.nc.includes(t) ? 'NC' : x.na.includes(t) ? 'NA' : 'C');
  const et = { numero: E.numero, vRec: eq ? eq.dados.vRec : '', vTeste: eq ? eq.dados.vTeste : '', vMang: eq ? eq.dados.vMang : '' }, volta = () => eq && !eq.excluido ? extFicha(eqId) : extLista(), mats = HID_MAT.filter(m => (E.pad || {})[m[0]]);
  let foto = null; if (x.foto) { busy(true, 'Abrindo…'); try { foto = { chave: x.foto, src: (await obterMidias([x.foto]))[x.foto] || null }; } finally { busy(false); } }
  const falta = () => hid ? mats.filter(m => x.mat[m[0]] !== undefined && x.mat[m[0]] !== '' && +x.mat[m[0]] < E.pad[m[0]]).map(m => m[1]) : [], ncs = () => x.nl === 'Sim' ? IT.filter(t => rs[t] === 'NC') : [], temNC = () => x.nl === 'Não localizado' || ncs().length > 0 || falta().length > 0;
  const tela = () => {
    const y0 = window.scrollY, nc = temNC(), sit = !pode && x.resolvido === 'Não';
    $('#view').innerHTML = `<div id="xIn">${topo('Inspeção · ' + extNome(E))}<div class="sec"><h2>${esc(E.local)}</h2><div class="in">
     <div class="f c6"><label>Data *</label><input type="date" data-k="data" value="${esc(x.data)}"></div><div class="f c6"><label>Inspetor *</label><input ${LS_RESP} data-k="por" value="${esc(x.por)}"></div>
     ${hid ? '' : `<div class="f c12"><label>O extintor está no local?</label><div class="opts">${EXT_LOCAL.map(t => `<label><input type="radio" name="nl" value="${t}" ${x.nl === t ? 'checked' : ''}>${t}</label>`).join('')}</div></div>`}
     ${!org && x.nl === 'Sim' ? `<div class="c12 hint">Confira na etiqueta. O que você corrigir aqui muda também no cadastro.</div>${hid ? `<div class="f c4"><label>Teste das mangueiras vence em</label><input type="date" data-e="vMang" value="${esc(et.vMang)}"></div>` : `<div class="f c4"><label>Nº do cilindro</label><input data-e="numero" value="${esc(et.numero)}"></div><div class="f c4"><label>Recarga vence em</label><input type="date" data-e="vRec" value="${esc(et.vRec)}"></div><div class="f c4"><label>Teste hidrostático vence em</label><input type="date" data-e="vTeste" value="${esc(et.vTeste)}"></div>`}` : ''}</div></div>
     ${x.nl === 'Sim' ? `<div class="sec"><h2>Itens${pode ? '<button type="button" class="sm" id="xC" style="margin-left:12px">Tudo conforme</button>' : ''}</h2><div class="in">${IT.map((t, i) => `<div class="f c6"><label>${t}</label><div class="opts">${[['C', 'Conforme'], ['NC', 'Não conforme'], ['NA', 'Não se aplica']].map(([v, l]) => `<label><input type="radio" name="it${i}" data-it="${t}" value="${v}" ${rs[t] === v ? 'checked' : ''}>${l}</label>`).join('')}</div></div>`).join('')}
      ${mats.length ? `<div class="c12"><label>Material encontrado no abrigo</label></div>${mats.map(m => `<div class="f c4"><label>${esc(m[1])} (deve ter ${E.pad[m[0]]})</label><input inputmode="numeric" data-mat="${m[0]}" value="${esc(x.mat[m[0]])}"></div>`).join('')}` : ''}</div></div>` : ''}
     <div class="sec"><h2>${nc ? 'Não conformidade' : 'Observações'}</h2><div class="in">${nc ? `<div class="c12"><b>${esc([x.nl === 'Não localizado' ? x.nl : '', ...ncs(), ...falta().map(t => 'Falta: ' + t)].filter(Boolean).join(', '))}</b></div>` : ''}
      <div class="f c12"><label>${nc ? 'Descrição *' : 'Observações'}</label><textarea data-k="obs" rows="2">${esc(x.obs)}</textarea></div>
      ${nc ? `<div class="f c12"><label>Resolvido no momento? *</label><div class="opts">${['Sim', 'Não'].map(v => `<label><input type="radio" name="rso" value="${v}" ${x.resolvido === v ? 'checked' : ''}>${v}</label>`).join('')}</div></div>
       ${x.resolvido === 'Não' ? `<div class="f c12"><label>Ação *</label><textarea data-k="acao" rows="2">${esc(x.acao)}</textarea></div><div class="f c4"><label>Responsável *</label><input ${LS_RESP} data-k="resp" value="${esc(x.resp)}"></div><div class="f c4"><label>Prazo *</label><input type="date" data-k="prazo" value="${esc(x.prazo)}"></div><div class="f c4"><label>Situação</label><select data-k="status">${ST_PLANO.map(t => `<option ${x.status === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>` : ''}` : ''}
      <div class="c12"><div class="ofoto">${foto ? `${foto.src ? `<img src="${foto.src}" alt="Foto da inspeção">` : '<span class="hint">Foto indisponível sem internet</span>'}${pode ? '<button type="button" class="sm dan" id="xRf">Remover foto</button>' : ''}` : pode ? '<label class="btn"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-ft hidden></label><label class="btn"><em class="i i-imagem"></em> Galeria<input type="file" accept="image/*" data-ft hidden></label><span class="hint">Opcional · 1 foto</span>' : '<span class="hint">Sem foto</span>'}</div></div></div></div>
     <div class="formbar">${org && pode ? '<button class="dan" id="xD">Retirar inspeção</button>' : ''}<div style="flex:1"></div><button id="xV">Voltar</button>${org ? pode || sit ? `<button class="pri" id="xS">${pode ? 'Salvar' : 'Salvar situação'}</button>` : '' : '<button id="xS">Salvar</button><button class="pri" id="xP">Salvar e ir para o próximo</button>'}</div></div>`;
    ligaVolta(volta); $('#xV').onclick = () => sairTela(volta);
    $$('#xIn [data-k]').forEach(el => el.oninput = el.onchange = () => { x[el.dataset.k] = el.value; SUJO = true; }); $$('#xIn [data-e]').forEach(el => el.oninput = () => { et[el.dataset.e] = el.value; SUJO = true; });
    $$('#xIn [name=nl]').forEach(el => el.onchange = () => { x.nl = el.value; SUJO = true; tela(); }); $$('#xIn [name=rso]').forEach(el => el.onchange = () => { x.resolvido = el.value; SUJO = true; tela(); });
    $$('#xIn [data-it]').forEach(el => el.onchange = () => { const a = temNC(), n = ncs().length; rs[el.dataset.it] = el.value; SUJO = true; if (a !== temNC() || n !== ncs().length) tela(); }); $$('#xIn [data-mat]').forEach(el => { el.oninput = () => { x.mat[el.dataset.mat] = el.value.trim(); SUJO = true; }; el.onchange = tela; });
    if ($('#xC')) $('#xC').onclick = () => { IT.forEach(t => rs[t] = 'C'); mats.forEach(m => x.mat[m[0]] = E.pad[m[0]]); SUJO = true; tela(); };
    $$('#xIn [data-ft]').forEach(el => el.onchange = async () => { const f = el.files[0]; if (!f) return; busy(true, 'Preparando foto…'); try { foto = { chave: '', src: 'data:image/jpeg;base64,' + await prepararFoto(f) }; SUJO = true; tela(); } catch (z) { toast(z.message, 5000); } finally { busy(false); } });
    if ($('#xRf')) $('#xRf').onclick = () => { foto = null; SUJO = true; tela(); };
    if (!pode) $$('#xIn input,#xIn textarea,#xIn select').forEach(el => { el.disabled = !(sit && el.dataset.k === 'status'); });
    if ($('#xS')) $('#xS').onclick = () => grava(); if ($('#xP')) $('#xP').onclick = () => grava(true);
    if ($('#xD')) $('#xD').onclick = async () => { if (!(await confirma('Retirar esta inspeção do histórico?', 'Retirar'))) return; const n = S.registros.find(z => z.id === regId), dd = JSON.parse(JSON.stringify(n.dados)); dd.itens = dd.itens.filter(z => z.id !== itId); await salvarRegistro('extintor', regId, n.data, dd); SUJO = false; toast('Inspeção retirada'); volta(); };
    window.scrollTo(0, y0);
  };
  const grava = async prox => {
    const no = t => (toast(t, 5000), false), vz = v => !String(v || '').trim(), nc = temNC(), mes = String(x.data).slice(0, 7);
    if (pode) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x.data || '')) return no('Informe a data da inspeção.'); if (x.data > hoje() && !ehTeste()) return no('A data da inspeção não pode ser futura.');
      if (org && mes !== reg.dados.mes) return no('Para mudar o mês, retire esta inspeção e faça outra.'); if (vz(x.por)) return no('Informe o inspetor.');
      if (x.nl === 'Sim') { const f = IT.find(t => !rs[t]); if (f) return no(`Responda o item: ${f}.`); const m = mats.find(z => !/^\d{1,2}$/.test(String(x.mat[z[0]] === undefined ? '' : x.mat[z[0]]))); if (m) return no(`Informe quantas unidades de ${m[1]} foram encontradas.`); if (!org && !hid && vz(et.numero)) return no('Informe o número do cilindro.'); }
      if (nc && vz(x.obs)) return no('Descreva a não conformidade.'); if (nc && !x.resolvido) return no('Informe se foi resolvido no momento.');
      if (nc && x.resolvido === 'Não' && (vz(x.acao) || vz(x.resp) || !x.prazo)) return no('Informe a ação, o responsável e o prazo.');
    }
    const mudou = !org && x.nl === 'Sim' && ['numero', 'vRec', 'vTeste', 'vMang'].filter(k => String(et[k] || '').trim() !== String(eq.dados[k] || '')), novoNum = mudou && mudou.includes('numero') ? et.numero.trim().toUpperCase() : '';
    if (novoNum) { const dup = extRegs(S.empresaId, 'equip').find(z => z.id !== eqId && !z.dados.baixado && !ehHid(z.dados) && extChave(z.dados.numero) === extChave(novoNum)); if (dup) return no(`Já existe ${extNome(dup.dados)} em ${dup.dados.local}. Confira o número.`); }
    const base = 'exi-' + S.empresaId + '-' + mes + '-' + S.user.id, limite = r => !r || JSON.stringify(r.dados).length < 36000; let id = regId;
    if (!id) { id = base; for (let i = 2; !limite(S.registros.find(z => z.id === id && !z.excluido)) || S.registros.some(z => z.id === id && z.excluido); i++) id = base + '-' + i; }   // muitas inspeções no mês: continua em outro registro
    busy(true, 'Salvando…');
    try {
      if (foto && !foto.chave && foto.src) foto.chave = await guardarMidia(foto.src.split(',')[1], 'image/jpeg', id);
      const t = v => String(v || '').trim(), nv = nc && x.resolvido === 'Não', lm = {}; if (x.nl === 'Sim') mats.forEach(m => lm[m[0]] = +x.mat[m[0]]);
      const o = pode ? { id: x.id, eq: x.eq, te: E.te, numero: novoNum || E.numero, local: E.local, tipo: org ? org.tipo : E.tipo || '', data: x.data, por: t(x.por), nl: x.nl, nc: ncs(), na: x.nl === 'Sim' ? IT.filter(z => rs[z] === 'NA') : [], ...(hid ? { pad: E.pad || {}, mat: lm, falta: falta() } : {}), obs: t(x.obs), resolvido: nc ? x.resolvido : '', acao: nv ? t(x.acao) : '', resp: nv ? t(x.resp) : '', prazo: nv ? x.prazo : '', status: nv ? x.status : '', foto: foto && foto.chave || '', ...(nv && x.feitaEm ? { feitaEm: x.feitaEm } : {}) } : Object.assign({}, org, { status: x.status });
      const n = S.registros.find(z => z.id === id), dd = n ? JSON.parse(JSON.stringify(n.dados)) : { k: 'insp', mes, itens: [] }, i = dd.itens.findIndex(z => z.id === o.id); i < 0 ? dd.itens.push(o) : dd.itens[i] = o;
      await salvarRegistro('extintor', id, mes + '-01', dd);
      if (mudou && mudou.length) { const q = S.registros.find(z => z.id === eqId), de = JSON.parse(JSON.stringify(q.dados)); mudou.forEach(k => de[k] = k === 'numero' ? novoNum : et[k]); await salvarRegistro('extintor', eqId, q.data, de); }
    } finally { busy(false); }
    SUJO = false; toast(navigator.onLine ? 'Inspeção salva' : 'Salva no aparelho. Será enviada quando houver internet.', 3500);
    if (!prox) return volta(); const l = extLinhas(S.empresaId).filter(z => !z.d.baixado), p = l.findIndex(z => z.r.id === eqId), s = l.slice(p + 1).concat(l.slice(0, p)).find(z => !z.feita);
    if (s) { window.scrollTo(0, 0); return extInsp(s.r.id); } toast('Todos os equipamentos já foram inspecionados neste mês.', 5000); XF = ''; extLista();
  };
  window.scrollTo(0, 0); tela();
}
/* relatório mensal: a última inspeção de cada equipamento no mês */
function extRelatorio() {
  const ms = [...new Set(extInsps(S.empresaId).map(y => y.x.data.slice(0, 7)))];
  const gera = m => { const h = montaExt(m); return pdfHtml(h, `Extintores_${m}_` + String(nomeEmp(empresa(S.empresaId))).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf'); };
  if (ms.length === 1) return gera(ms[0]);
  dialogo(`<h3 style="margin-top:0">Relatório de extintores e hidrantes</h3><div class="f"><label>Mês</label><select id="xM">${ms.map(m => `<option value="${m}">${mesExt(m)}</option>`).join('')}</select></div><div class="dlgbar"><button id="xF1">Fechar</button><button class="pri" id="xG">Gerar PDF</button></div>`, fim => { $('#xF1').onclick = () => fim(); $('#xG').onclick = () => { const m = $('#xM').value; fim(); gera(m); }; });
}
function montaExt(mes) {
  const e = empresa(S.empresaId) || {}, vis = {}, l = extInsps(S.empresaId).filter(y => y.x.data.slice(0, 7) === mes && !vis[y.x.eq] && (vis[y.x.eq] = 1)).map(y => y.x).sort((a, b) => ehHid(a) - ehHid(b) || a.local.localeCompare(b.local, 'pt-BR', { numeric: true })), br = t => esc(t).replace(/\n/g, '<br>');
  const eqs = extRegs(S.empresaId, 'equip'), sem = eqs.filter(r => !r.dados.baixado && !vis[r.id] && diaLocal(r.criado).slice(0, 7) <= mes), nc = l.filter(extNC), eqD = x => (eqs.find(r => r.id === x.eq) || { dados: {} }).dados, td = 'style="padding:5px 6px;border-bottom:1px solid #dfe7e3;vertical-align:top;text-align:left"', th = 'style="padding:5px 6px;text-align:left;font-size:8pt;color:#5d6b66;border-bottom:1.5px solid #007f68"';
  const chip = x => `<span class="ich ${x.nl === 'Retirado para recarga' ? 'AV' : !extNC(x) ? 'C' : extAb(x) ? 'NC' : 'C'}">${x.nl === 'Retirado para recarga' ? 'Em recarga' : !extNC(x) ? 'Conforme' : extAb(x) ? 'Não conforme' : 'Corrigido'}</span>`, vd = d => extVenc(d).map(y => `${y.t === 'Recarga' ? 'Recarga' : 'Teste'} ${fmtD(y.v)}${y.st === 'venc' ? ' <b style="color:#b3261e">(vencido)</b>' : ''}`).join('<br>') || '—';
  return `<div class="insp">${CSS_INSP}<div class="ih"><img src="img/logo-doc.png"><div style="flex:1"><div class="ik">Romseg · Segurança e Saúde do Trabalho</div><h1>Inspeção mensal de extintores e hidrantes</h1></div></div>
   <div class="igrid"><div style="flex:2"><small>Empresa</small><b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `<div style="font-size:8pt;color:#5d6b66">CNPJ ${esc(e.cnpj)}</div>` : ''}</div><div><small>Mês</small><b>${mesExt(mes)}</b></div><div style="flex:1.4"><small>Inspetor</small><b>${esc([...new Set(l.map(x => x.por))].join(', '))}</b></div></div>
   <div class="igrid"><div><small>Inspecionados</small><b>${l.length}</b></div><div><small>Não inspecionados</small><b>${sem.length}</b></div><div><small>Com não conformidade</small><b>${nc.length}</b></div><div><small>A corrigir</small><b>${l.filter(extAb).length}</b></div></div>
   <table style="width:100%;border-collapse:collapse;font-size:8.5pt;margin-top:12px"><thead><tr>${['Data', 'Equipamento', 'Local', 'Validade atual', 'Resultado'].map(t => `<th ${th}>${t}</th>`).join('')}</tr></thead><tbody>${l.map(x => `<tr class="pq"><td ${td}>${fmtD(x.data)}</td><td ${td}><b>${esc(extNome(x))}</b><br>${ehHid(x) ? 'Abrigo' : esc([x.tipo, eqD(x).cap].filter(Boolean).join(' · '))}</td><td ${td}>${esc(x.local)}</td><td ${td}>${vd(eqD(x))}</td><td ${td}>${chip(x)}</td></tr>`).join('')}</tbody></table>
   ${sem.length ? `<div class="icom pq"><div class="ilbl">Não inspecionados no mês</div>${sem.map(r => `${esc(extNome(r.dados))} (${esc(r.dados.local)})`).join('; ')}</div>` : ''}
   ${nc.length ? `<h2 style="margin:16px 0 6px">Não conformidades e ações</h2>${nc.map(x => `<div class="ag pq"><div><div class="agt"><b>${esc(extNome(x))} · ${esc(x.local)}</b>${chip(x)}</div><small>Não conformidade</small>${esc(extProbl(x))}. ${br(x.obs)}<small>Ação</small>${x.resolvido === 'Sim' ? 'Resolvido no momento da inspeção.' : br(x.acao)}${x.resolvido === 'Não' ? `<div class="agl"><div><small>Responsável</small>${esc(x.resp)}</div><div><small>Prazo</small>${fmtD(x.prazo)}</div><div><small>Situação</small>${esc(x.status)}</div></div>` : ''}</div></div>`).join('')}` : ''}
   <div class="irod">Portal ROMSEG · Gestão Integrada de SST</div></div>`;
}

/* ===================== DADOS MENSAIS PARA OS INDICADORES =====================
   Um registro por empresa e mês, lançado pelo cliente (perfil Cliente) ou pela equipe.
   Campo vazio = ainda não informado; zero = informado que não houve. */
const mesExt = m => /^\d{4}-\d{2}$/.test(m || '') ? MESES_EXT[+m.slice(5) - 1].replace(/^./, c => c.toUpperCase()) + ' de ' + m.slice(0, 4) : '';
const IND_SECOES = [
  ['Acidentes e incidentes', [['fatais', 'Acidentes fatais'], ['comAfast', 'Acidentes com afastamento (sem contar os fatais)'], ['semAfast', 'Acidentes sem afastamento'], ['diasPerdidos', 'Dias perdidos no mês (com os debitados, se houver)'], ['incidentes', 'Incidentes'], ['trajeto', 'Acidentes de trajeto (informe só aqui)']]],
  ['Não conformidades das inspeções', [['conformes', 'Itens conformes'], ['naoConformes', 'Itens não conformes']]],
  ['Horas e custos', [['efetivo', 'Número de empregados no mês'], ['horasTrab', 'Horas trabalhadas no mês (HHER)', 1], ['horasTreino', 'Horas de treinamento no mês', 1], ['custoEpi', 'Custo dos EPIs no mês (R$), se a empresa controlar', 2]]]];
const IND_CAMPOS = IND_SECOES.flatMap(x => x[1]);
/* campos que, além da quantidade, pedem a área onde aconteceu (d.areas = { campo: [{ area, qtd }] }) */
const IND_AREA = { fatais: 'Acidentes fatais', comAfast: 'Acidentes com afastamento', semAfast: 'Acidentes sem afastamento', diasPerdidos: 'Dias perdidos', incidentes: 'Incidentes' };
/* "1.234,56" ou "1234.56" → 1234.56 ; inválido → null */
function numBR(t) {
  t = String(t ?? '').replace(/R\$|\s/g, ''); if (!t) return '';
  if (t.includes(',')) { if (!/^(\d+|\d{1,3}(\.\d{3})+),\d{1,2}$/.test(t)) return null; t = t.replace(/\./g, '').replace(',', '.'); }
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : null;
}
const fmtN = (v, tipo) => v === '' || v == null ? '' : Number(v).toLocaleString('pt-BR', tipo === 2 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
const totDesv = d => (d.desvios || []).reduce((a, x) => a + (+x.qtd || 0), 0);
const faltaInd = d => IND_CAMPOS.filter(([k]) => k !== 'custoEpi' && d[k] === '' || d[k] == null).length;   // os desvios vêm da auditoria comportamental
let IANO = '';
/* último mês que os indicadores mostram: o atual; só na empresa de teste, até dezembro do ano que vem, para simular */
const mesLimite = () => ehTeste() ? +hoje().slice(0, 4) + 1 + '-12' : hoje().slice(0, 7);
function indLista() {
  if (ehCliente()) { const m = S.user.empresas || []; if (!m.includes(S.empresaId)) S.empresaId = m.find(empresa) || m[0] || ''; }
  VIEW = indLista; SUJO = false; modAt('indicador'); menu(ehCliente() ? 'graf' : 'empresa');
  const e = empresa(S.empresaId), h = hoje(); IANO = IANO || h.slice(0, 4); if (IANO > mesLimite().slice(0, 4)) IANO = h.slice(0, 4); $('#empTopo').textContent = nomeEmp(e);
  if (!e) { $('#view').innerHTML = '<div class="empty">Os dados da sua empresa ainda não chegaram a este aparelho. Conecte-se à internet e aguarde a sincronização.</div>'; return; }
  const regs = {}; regsEmp('indicador').forEach(r => { regs[r.dados.mes] = r; });
  const meses = Array.from({ length: 12 }, (_, i) => `${IANO}-${String(12 - i).padStart(2, '0')}`).filter(m => m <= mesLimite());
  const anos = (ehTeste() ? [-1, 0, 1, 2] : [0, 1, 2]).map(i => String(+h.slice(0, 4) - i)), minhas = (S.user.empresas || []).map(empresa).filter(Boolean);
  $('#view').innerHTML = (ehCliente() ? `<div class="cab"><div><small>Olá, ${esc(String(S.user.nome).split(' ')[0])}</small><h1>${esc(nomeEmp(e))}</h1></div></div>` : topo('Indicadores')) + `
   <p class="hint" style="margin-top:-8px">Um lançamento por mês, com os dados do estabelecimento. Eles compõem o relatório de indicadores da empresa.</p>${isAdm() ? '<div class="toolbar"><button class="pri" id="iRel"><em class="i i-doc"></em> Relatório mensal</button></div>' : ''}
   <div class="toolbar">${ehCliente() && minhas.length > 1 ? `<select id="iE" aria-label="Empresa">${minhas.map(x => `<option value="${esc(x.id)}" ${x.id === S.empresaId ? 'selected' : ''}>${esc(nomeEmp(x))}</option>`).join('')}</select>` : ''}<select id="iA" aria-label="Ano" style="flex:0 0 130px;min-width:0">${anos.map(a => `<option ${a === IANO ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
   <div class="tiles">${meses.map(m => { const r = regs[m], f = r ? faltaInd(r.dados) : 0, d = r && r.dados, dv = desvMes(S.empresaId, m, d).tot, sf = funFalta(S.empresaId, m);
     return `<button class="tile" data-mes="${m}"><div class="ic"><em class="i i-cal"></em></div><div><b>${mesExt(m)}</b><span>${r ? `${fmtN(d.horasTrab) || '—'} h trabalhadas · ${dv == null ? 'sem auditoria comportamental' : dv + ' desvio(s)'} · alterado por ${esc(r.atualizadoPor)}` : m === h.slice(0, 7) ? 'Mês em curso' : 'Nada lançado'}${(q => q ? ` · lista com ${fmtN(q.n)} funcionário(s)` : '')(funMes(S.empresaId, m))}</span></div><span class="tag ${!r ? 's-na' : f || sf ? 's-ab' : 's-ok'}">${!r ? 'A lançar' : f ? `Falta(m) ${f}` : sf ? 'Falta a lista' : 'Completo'}</span>${r && r._pendente ? '<em class="i i-relogio" title="Ainda não enviado"></em>' : ''}${SETA}</button>`; }).join('')}</div>`;
  if (!ehCliente()) { ligaVolta(); if ($('#iRel')) $('#iRel').onclick = () => relMensal(); }
  if ($('#iE')) $('#iE').onchange = ev => { S.empresaId = ev.target.value; kv.set('empresa', S.empresaId); indLista(); };
  $('#iA').onchange = ev => { IANO = ev.target.value; indLista(); };
  $$('[data-mes]').forEach(b => b.onclick = () => indForm(b.dataset.mes));
  window.scrollTo(0, 0);
}
/* ---------- lista de funcionários informada pela empresa, mês a mês ----------
   A lista atual fica nos registros "funcionarios-<empresa>-<parte>", em partes de 200: l = [[matrícula, nome, função]]. Alimenta a matriz de treinamento (baseTr).
   Cada importação é feita dentro de um mês e guarda o que mudou em "funmes-<empresa>-<AAAA-MM>": ent, sai e mud (de, para), sempre em relação à lista do mês anterior. */
const FUN_INI = '2026-12';   // antes deste mês a lista não era pedida
const funRegs = emp => S.registros.filter(r => r.modulo === 'funcionarios' && !r.excluido && r.empresa === emp && !r.dados.mes).sort((a, b) => +a.id.split('-').pop() - +b.id.split('-').pop());
const funLista = emp => funRegs(emp).flatMap(r => r.dados.l || []).map(([matr, nome, cargo]) => ({ matr, nome, cargo }));
const funInfo = emp => { const r = funRegs(emp)[0], n = r ? funLista(emp).length : 0; return n ? { n, em: r.dados.em, por: r.atualizadoPor } : null; };
/* lista sem atualização há mais de 30 dias: vira pendência da equipe. Empresa que nunca enviou lista não entra */
const FUN_DIAS = 30;
const funAtr = emp => { const i = funInfo(emp), e = empresa(emp) || {}; if (!i || !dataOk(i.em) || e.contrato === 'Suspenso' || tipoCli(e) === 'Serviço pontual') return 0; const n = difDias(i.em, hoje()); return n > FUN_DIAS ? n : 0; };
const funMeses = emp => S.registros.filter(r => r.modulo === 'funcionarios' && !r.excluido && r.empresa === emp && r.dados.mes).sort((a, b) => b.dados.mes.localeCompare(a.dados.mes));
const funMes = (emp, mes) => { const r = funMeses(emp).find(x => x.dados.mes === mes); return r ? Object.assign({ por: r.atualizadoPor }, r.dados) : null; };
const funUlt = emp => { const r = funMeses(emp)[0]; return r ? r.dados.mes : ''; };
const funFalta = (emp, mes) => mes >= FUN_INI && mes > funUlt(emp);   // mês anterior à última lista enviada não fica pendente
const funVelho = () => { if (!(S.versaoServ && S.versaoServ < 28)) return false; toast(ehCliente() ? 'O envio da lista de funcionários está sendo atualizado. Tente mais tarde.' : 'Atualize antes o servidor (Código.gs, versão 28).', 6000); return true; };
const funCont = q => q.ini ? 'Primeira lista enviada.' : q.nEnt + q.nSai + q.nMud ? [q.nEnt && `${fmtN(q.nEnt)} ${q.nEnt === 1 ? 'entrou' : 'entraram'}`, q.nSai && `${fmtN(q.nSai)} ${q.nSai === 1 ? 'saiu' : 'saíram'}`, q.nMud && `${fmtN(q.nMud)} com dados alterados`].filter(Boolean).join(', ') + '.' : 'Ninguém entrou nem saiu.';
/* o que mudou de a para b. Casa pela matrícula; quem sobra dos dois lados com o mesmo nome (único) só trocou de matrícula */
function funCompara(a, b) {
  const k = p => norm(p.matr), am = new Map(a.map(p => [k(p), p])), bk = new Set(b.map(k)), mud = []; let ent = b.filter(p => !am.has(k(p))), sai = a.filter(p => !bk.has(k(p)));
  b.forEach(p => { const x = am.get(k(p)); if (x && (chNome(x.nome) !== chNome(p.nome) || chNome(x.cargo) !== chNome(p.cargo))) mud.push([x, p]); });
  const um = (l, n) => { const f = l.filter(p => chNome(p.nome) === n); return f.length === 1 ? f[0] : null; };
  ent.slice().forEach(p => { const n = chNome(p.nome), x = um(sai, n); if (x && um(ent, n)) { mud.push([x, p]); ent = ent.filter(y => y !== p); sai = sai.filter(y => y !== x); } });
  return { ent, sai, mud };
}
const funMudTxt = (x, p) => [chNome(x.nome) !== chNome(p.nome) && `nome: ${x.nome} → ${p.nome}`, norm(x.matr) !== norm(p.matr) && `matrícula: ${x.matr} → ${p.matr}`, chNome(x.cargo) !== chNome(p.cargo) && `função: ${x.cargo} → ${p.cargo}`].filter(Boolean).join('; ');
/* resumo na tela: quem entrou, quem saiu e o que mudou */
function funResumo({ ent, sai, mud }) {
  const bl = (cls, t, l) => l.length ? `<div style="margin:14px 0 0"><span class="tag ${cls}">${t}: ${fmtN(l.length)}</span>${l.slice(0, 200).map(x => `<div style="padding:5px 0;border-bottom:1px solid var(--bd)">${x}</div>`).join('')}${l.length > 200 ? `<div class="hint">e mais ${fmtN(l.length - 200)}</div>` : ''}</div>` : '', pe = p => `${esc(p.nome)}<br><small class="hint">Mat. ${esc(p.matr)} · ${esc(p.cargo)}</small>`;
  return bl('s-nc', 'Saem da lista', sai.map(pe)) + bl('s-ok', 'Entram na lista', ent.map(pe)) + bl('s-ab', 'Dados alterados', mud.map(([x, p]) => `${esc(p.nome)}<br><small class="hint">${esc(funMudTxt(x, p))}</small>`));
}
/* parte da tela do mês que cuida da lista */
function funSec(emp, mes, pode) {
  const q = funMes(emp, mes), i = funInfo(emp), ult = funUlt(emp), aberto = mes >= ult, bot = pode && aberto;
  return `<p style="margin:0 0 4px">${q ? `<b>Lista do mês enviada</b> em ${fmtD(q.em)} por ${esc(q.por)}, com <b>${fmtN(q.n)}</b> funcionário(s). ${funCont(q)}` : !aberto ? `Nenhuma lista enviada neste mês. A lista atual é a de ${mesExt(ult).toLowerCase()}.` : `<b>Falta enviar a lista deste mês.</b>${i ? ` A última tem ${fmtN(i.n)} funcionário(s), de ${fmtD(i.em)}.` : ''}`}</p>
   ${bot ? `<p class="hint" style="margin:0 0 12px">${i ? 'Baixe a planilha, que já vem com a última lista. Apague quem saiu, inclua quem entrou e importe de volta.' : 'Baixe o modelo, preencha matrícula, nome completo e função de cada funcionário e importe de volta.'} O portal compara com a lista anterior e mostra o que muda antes de gravar.${q ? ' Se importar de novo, a lista deste mês é corrigida.' : ''}</p>` : ''}
   <div class="cbtns" style="margin:0">${bot ? `<button type="button" id="uX"><em class="i i-doc"></em> ${i ? 'Baixar planilha' : 'Baixar modelo'}</button><label class="btn${q ? '' : ' pri'}">${q ? 'Importar de novo' : 'Importar lista do mês'}<input type="file" id="uI" accept=".xlsx,.xls,.csv" hidden></label>` : ''}${i ? '<button type="button" id="iFn">Ver lista</button>' : ''}</div>`;
}
let FQ = '';
function funTela(mes) {
  VIEW = () => funTela(mes); SUJO = false; menu(ehCliente() ? 'graf' : 'empresa'); const emp = S.empresaId, l = funLista(emp), i = funInfo(emp), q = funMes(emp, mes);
  $('#view').innerHTML = topo('Lista de funcionários') + `<p class="hint" style="margin-top:-8px">Quem trabalha hoje na empresa, pela última lista enviada. Ela alimenta a matriz de treinamento.</p>
   ${q && !q.ini && q.nEnt + q.nSai + q.nMud ? `<div class="sec"><h2>O que mudou em ${mesExt(mes).toLowerCase()}</h2><div class="in"><div class="c12"><p style="margin:0">${funCont(q)}</p>${q.ent ? funResumo(funObj(q)) : ''}</div></div></div>` : ''}
   ${l.length ? `<div class="toolbar"><input id="uQ" placeholder="Buscar por matrícula, nome ou função…" value="${esc(FQ)}"><button id="uX"><em class="i i-doc"></em> Baixar planilha</button></div><p class="hint" id="uN"></p><div id="uT"></div>` : '<div class="empty">Nenhuma lista enviada ainda.</div>'}`;
  ligaVolta(() => indForm(mes)); if (!l.length) return window.scrollTo(0, 0); $('#uX').onclick = () => funXls(emp, l);
  const lin = () => { const q = norm(FQ), f = l.filter(p => !q || norm(p.matr + ' ' + p.nome + ' ' + p.cargo).includes(q)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')); $('#uN').textContent = `${i.n} funcionário(s) · atualizada em ${fmtD(i.em)} por ${i.por}${q ? ` · ${f.length} encontrado(s)` : ''}`;
    $('#uT').innerHTML = f.length ? `<table class="list"><thead><tr><th>Matrícula</th><th>Nome completo</th><th>Função</th></tr></thead><tbody>${f.map(p => `<tr><td>${esc(p.matr)}</td><td>${esc(p.nome)}</td><td>${esc(p.cargo)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Ninguém encontrado.</div>'; };
  $('#uQ').oninput = e => { FQ = e.target.value; lin(); }; lin(); window.scrollTo(0, 0);
}
const funObj = q => { const o = ([matr, nome, cargo]) => ({ matr, nome, cargo }); return { ent: q.ent.map(o), sai: q.sai.map(o), mud: q.mud.map(([a, b]) => [o(a), o(b)]) }; };
async function funXls(emp, l) {
  busy(true, 'Gerando planilha…'); try { await carregaXlsx(); const ws = XLSX.utils.aoa_to_sheet([['Matrícula', 'Nome completo', 'Função'], ...l.map(p => [p.matr, p.nome, p.cargo])]); ws['!cols'] = [{ wch: 14 }, { wch: 42 }, { wch: 30 }];
    for (let i = 2; i < Math.max(l.length, 300) + 200; i++) { const c = ws['A' + i]; if (c) c.z = '@'; }   // matrícula como texto: não perde o zero da frente
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Funcionários'); XLSX.writeFile(wb, 'Lista_de_funcionarios_' + nomeEmp(empresa(emp)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 40) + '.xlsx'); toast('Planilha baixada. Depois de preencher, use o botão Importar planilha.', 5000); } catch (x) { toast(x.message || 'Erro ao gerar a planilha', 5000); } finally { busy(false); }
}
/* devolve true se a lista foi gravada */
async function funImporta(emp, arq, mes) {
  let ls; busy(true, 'Lendo planilha…'); try { await carregaXlsx(); const wb = XLSX.read(await arq.arrayBuffer(), { type: 'array' }); ls = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '', blankrows: true }); } catch (x) { return toast('Não foi possível ler a planilha. Use o modelo do portal.', 5000); } finally { busy(false); }
  const acha = (c, re) => c.findIndex(x => re.test(chNome(x))), rN = /^(nome|colaborador|funcionario|empregado)/, rF = /^(funcao|cargo)/, rM = /^(matricula|mat\b|registro|chapa|re$)/;
  const ic = ls.slice(0, 15).findIndex(c => acha(c, rN) >= 0 && acha(c, rF) >= 0 && acha(c, rM) >= 0); if (ic < 0) return toast('A planilha precisa ter as colunas Matrícula, Nome completo e Função. Baixe o modelo do portal.', 7000);
  const [cm, cn, cf] = [rM, rN, rF].map(re => acha(ls[ic], re)), limpo = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n), l = [], er = [], ms = new Map();
  ls.slice(ic + 1).forEach((c, i) => { const p = { matr: limpo(c[cm], 20), nome: limpo(c[cn], 100), cargo: limpo(c[cf], 80) }, n = ic + 2 + i; if (!p.matr && !p.nome && !p.cargo) return;
    const f = [!p.matr && 'matrícula', !p.nome && 'nome', !p.cargo && 'função'].filter(Boolean); if (f.length) er.push(`Linha ${n}: falta ${f.join(' e ')}`); else if (ms.has(norm(p.matr))) er.push(`Linha ${n}: matrícula ${p.matr} repetida (já está na linha ${ms.get(norm(p.matr))})`); else ms.set(norm(p.matr), n); l.push(p); });
  if (er.length) return dialogo(`<h3 style="margin-top:0">Corrija a planilha e importe de novo</h3><p>Nada foi alterado.</p><div style="max-height:45vh;overflow:auto">${er.slice(0, 40).map(x => `<div style="padding:4px 0">${esc(x)}</div>`).join('')}${er.length > 40 ? `<div class="hint">e mais ${er.length - 40}</div>` : ''}</div><div class="dlgbar"><button class="pri" id="eF">Entendi</button></div>`, fim => { $('#eF').onclick = () => fim(); });
  if (!l.length) return toast('Nenhum funcionário na planilha.'); if (l.length > 10000) return toast('A lista aceita até 10.000 funcionários.', 5000);
  const at = funLista(emp), q = funMes(emp, mes), nm = {}; l.forEach(p => { nm[chNome(p.nome)] = (nm[chNome(p.nome)] || 0) + 1; }); const rep = Object.values(nm).filter(x => x > 1).length, dif = funCompara(at, l), nada = !(dif.ent.length + dif.sai.length + dif.mud.length), muito = at.length >= 5 && dif.sai.length > at.length * .3;
  const ok = await dialogo(`<h3 style="margin-top:0">${at.length ? 'O que muda na lista' : 'Primeira lista de funcionários'}</h3><div style="max-height:58vh;overflow:auto"><p style="margin:0">${at.length ? `A lista atual tem <b>${fmtN(at.length)}</b> funcionário(s) e a de ${mesExt(mes).toLowerCase()} fica com <b>${fmtN(l.length)}</b>.` : `<b>${fmtN(l.length)}</b> funcionário(s) na planilha.`}${at.length && nada ? ' Ninguém entrou, saiu nem mudou de função.' : ''}</p>
   ${muito ? `<div class="aviso" style="margin:12px 0 0"><b>Muita gente saindo.</b> Confira se a planilha está completa: ela precisa ter todos os funcionários, não só os novos.</div>` : ''}${rep ? `<div class="aviso" style="margin:12px 0 0">${rep} nome(s) aparece(m) mais de uma vez com matrículas diferentes. Na matriz, nomes iguais contam como uma pessoa só.</div>` : ''}${at.length ? funResumo(dif) : ''}${dif.sai.length && at.length ? '<p class="hint" style="margin:12px 0 0">Quem sai da lista fica como desligado na matriz de treinamento, com o histórico guardado.</p>' : ''}</div><div class="dlgbar"><button id="fN">Cancelar</button><button class="pri" id="fS">${at.length && !nada ? 'Confirmar mudanças' : 'Confirmar lista'}</button></div>`, fim => { $('#fN').onclick = () => fim(false); $('#fS').onclick = () => fim(true); });
  if (!ok) return;
  // corrigindo a lista do mesmo mês: o resumo continua sendo em relação ao mês anterior
  let base = at; if (q && !q.ini && q.ent) { const o = funObj(q), k = p => norm(p.matr), tira = new Set(o.ent.map(k)), vo = new Map(o.mud.map(([a, b]) => [k(b), a])); base = at.filter(p => !tira.has(k(p))).map(p => vo.get(k(p)) || p).concat(o.sai); }
  const ini = q ? !!q.ini : !at.length, f = ini ? { ent: [], sai: [], mud: [] } : funCompara(base, l), v = p => [p.matr, p.nome, p.cargo];
  const dm = { mes, em: hoje(), n: l.length, ini, nEnt: f.ent.length, nSai: f.sai.length, nMud: f.mud.length, ent: f.ent.map(v), sai: f.sai.map(v), mud: f.mud.map(([a, b]) => [v(a), v(b)]) };
  if (JSON.stringify(dm).length > 40000) { delete dm.ent; delete dm.sai; delete dm.mud; }   // mudança grande demais para uma célula: ficam só os números
  const regs = funRegs(emp), partes = Math.max(Math.ceil(l.length / 200), ...regs.map(r => +r.id.split('-').pop()));
  for (let i = 1; i <= partes; i++) { const id = `funcionarios-${emp}-${i}`, r = regs.find(x => x.id === id), pt = l.slice((i - 1) * 200, i * 200).map(v); if (i > 1 && r && JSON.stringify(r.dados.l) === JSON.stringify(pt)) continue; await salvarRegistro('funcionarios', id, hoje(), { em: hoje(), l: pt }, emp, true); }
  await salvarRegistro('funcionarios', `funmes-${emp}-${mes}`, mes + '-01', dm, emp, true);
  sincronizar(); FQ = ''; toast(`Lista de ${mesExt(mes).toLowerCase()} gravada. ${funCont(dm)}`, 5000); return true;
}
/* matriz × lista da empresa: quem está em uma e não está na outra */
function funConfere(E) {
  const b = baseTr(E), nl = new Set(funLista(E).map(p => chNome(p.nome))); if (!nl.size) return { sai: [], volta: [] };
  const na = p => nl.has(chNome(p.nome)); return { sai: b.pessoas.filter(p => !b.foraP(p) && !na(p)), volta: b.pessoas.filter(p => b.foraP(p) && na(p)) };
}
function funDif(E) {
  const { sai, volta } = funConfere(E), bl = (l, t, n, k) => l.length ? `<b style="display:block;margin:12px 0 4px">${t}</b><p class="hint" style="margin:0 0 6px">${n}</p><div class="opts" style="flex-direction:column;align-items:flex-start">${l.map((p, i) => `<label><input type="checkbox" data-${k}="${i}">${esc(p.nome)}${p.cargo ? ' · ' + esc(p.cargo) : ''}</label>`).join('')}</div>` : '';
  dialogo(`<h3 style="margin-top:0">Diferenças com a lista da empresa</h3><div style="max-height:55vh;overflow:auto">${bl(sai, 'Na matriz, mas não na lista', 'Marque quem saiu da empresa. O histórico fica guardado. Se for só o nome escrito diferente, corrija o nome na matriz.', 'fs')}${bl(volta, 'Na lista, mas marcado como saída na matriz', 'Marque quem deve voltar para a matriz.', 'fv')}</div><div class="dlgbar"><button id="dX">Fechar</button><button class="pri" id="dO">Aplicar</button></div>`, fim => {
    $('#dX').onclick = () => fim(); $('#dO').onclick = async () => { const s = $$('[data-fs]:checked').map(x => sai[+x.dataset.fs]), v = $$('[data-fv]:checked').map(x => volta[+x.dataset.fv]); if (!s.length && !v.length) return toast('Marque pelo menos um nome.'); const tira = new Set(v.flatMap(p => p.pks.map(k => 'f:' + k)));
      await salvaFora(E, l => l.filter(k => !tira.has(k)).concat(s.map(p => 'f:' + p.pk))); fim(); toast('Matriz atualizada'); reMat(); }; });
}
/* RIOs do mês, por data da ocorrência: já entram na contagem dos dados mensais (a pessoa acrescenta só o que não tem RIO).
   O cliente não recebe o RIO; o servidor manda só número, data, tipo e área em cfg.rios */
function riosMes(emp, mes) {
  const l = (ehCliente() ? ((S.cfg || {}).rios || []).filter(x => x.empresa === emp).map(x => ({ d: x })) : S.registros.filter(r => r.modulo === 'rio' && !r.excluido && r.empresa === emp).map(r => ({ d: r.dados })).concat(rascTodos(emp).map(x => ({ d: x.d, rasc: true }))));
  const tipo = d => d.tipoOcorr === 'Incidente' ? 'incidentes' : d.tipoOcorr !== 'Acidente' ? '' : (d.tipoAcid || []).includes('Acidente de trajeto') ? 'trajeto' : { 'Fatal': 'fatais', 'Com afastamento': 'comAfast', 'Sem afastamento': 'semAfast' }[d.classif] || '?';
  return l.filter(x => String(x.d.data || '').slice(0, 7) === mes && x.d.tipoOcorr !== 'Desvio crítico').map(x => ({ k: x.rasc ? '' : tipo(x.d), rasc: !!x.rasc, num: x.d.num ? numStr(x.d) : '', data: x.d.data, area: String(x.d.area || '').trim().slice(0, 80), tipo: x.d.tipoOcorr, classif: x.d.classif })).sort((a, b) => a.data.localeCompare(b.data));
}
const RIO_TP = { fatais: 'acidente fatal', comAfast: 'acidente com afastamento', semAfast: 'acidente sem afastamento', incidentes: 'incidente', trajeto: 'acidente de trajeto', '?': 'acidente sem classificação no RIO', '': 'RIO ainda não salvo' };
function indForm(mes) {
  VIEW = null; SUJO = false;
  const id = 'ind-' + S.empresaId + '-' + mes, r = S.registros.find(x => x.id === id && !x.excluido), d = Object.assign({ mes, desvios: [], treinos: [], semDesvios: false, obs: '' }, r ? JSON.parse(JSON.stringify(r.dados)) : {});
  // o que já tem RIO vem contado, com a área, nos campos ainda em branco
  const rm = riosMes(S.empresaId, mes), rN = k => rm.filter(x => x.k === k).length, rA = k => { const m = {}; rm.filter(x => x.k === k).forEach(x => { const c = norm(x.area); (m[c] = m[c] || { area: x.area, qtd: 0 }).qtd++; }); return Object.values(m); };
  d.areas = d.areas || {};
  if (ehCliente() || perm().lancar) ['fatais', 'comAfast', 'semAfast', 'incidentes', 'trajeto'].forEach(k => { if (rN(k) && (d[k] === '' || d[k] == null)) { d[k] = rN(k); if (IND_AREA[k]) d.areas[k] = rA(k); } });
  const avRio = () => { if (!rm.length) return ''; const sv = rm.filter(x => !x.rasc), ab = rm.length - sv.length, sc = rN('?'), n = sv.length, menos = ['fatais', 'comAfast', 'semAfast', 'incidentes', 'trajeto'].some(k => (+d[k] || 0) < rN(k));
    return `<div class="aviso" id="iRio"><b>${ehCliente() ? 'Sua empresa' : 'Esta empresa'} teve ${rm.length === 1 ? '1 RIO aberto' : rm.length + ' RIOs abertos'} neste mês.</b>${rm.map(x => `<div>• RIO ${x.num ? 'nº ' + esc(x.num) + ', ' : ''}${fmtD(x.data)}: ${RIO_TP[x.k]}${x.area ? ', ' + esc(x.area) : ''}</div>`).join('')}<div style="margin-top:6px">${menos ? 'Confira a contagem abaixo: ela tem menos ocorrências do que os RIOs.' : n - sc > 0 ? `${n - sc === 1 ? 'Ele já está' : 'Eles já estão'} na contagem abaixo. Acrescente só o que aconteceu e não tem RIO.` : ''}${sc ? ' O acidente sem classificação não entra sozinho: informe no campo certo.' : ''}${ab ? ' O RIO ainda não salvo só entra na contagem quando for concluído.' : ''}</div></div>`; };
  const pode = ehCliente() || perm().lancar, hc = horasPortal(S.empresaId, mes), dv = desvMes(S.empresaId, mes, d);
  $('#view').innerHTML = topo(mesExt(mes)) + `<div id="inF"><p class="hint" style="margin-top:-10px">${esc(nomeEmp(empresa(S.empresaId)))} · Se não houve nada no mês, informe 0. Deixe em branco só o que ainda não sabe.</p>${avRio()}
   ${secAc(IND_SECOES[0])}
   <div class="sec"><h2>Desvios</h2><div class="in"><div class="c12"><p style="margin:0 0 4px">${dv.n ? `<b>${fmtN(dv.tot)}</b> desvio(s), <b>${fmtN(dv.trat)}</b> tratado(s), em ${dv.n} auditoria(s) comportamental(is) neste mês.` : dv.tot == null ? 'Nenhuma auditoria comportamental neste mês.' : `<b>${fmtN(dv.tot)}</b> desvio(s) informados no modelo antigo.`}</p><p class="hint" style="margin:0 0 12px">Os desvios vêm sozinhos da auditoria comportamental. Não é preciso digitar aqui.</p><button type="button" class="sm" id="iCp">Abrir auditoria comportamental</button></div></div></div>
   ${IND_SECOES.slice(1).map(secInd).join('')}
   <div class="sec"><h2>Lista de funcionários do mês</h2><div class="in"><div class="c12" id="iFs"></div></div></div>
   <div class="sec"><h2>Treinamentos realizados no mês</h2><div class="in"><div class="c12"><p class="hint" style="margin:0 0 12px">Informe os que a própria empresa fez. Os realizados pela Romseg entram sozinhos no relatório. A foto do treinamento sai no relatório; o arquivo (lista de presença, por exemplo) fica só guardado no portal.</p><div id="tL"></div></div></div></div>
   <div class="sec"><h2>Observações</h2><div class="in"><div class="f c12"><textarea id="iO" rows="2" aria-label="Observações">${esc(d.obs)}</textarea></div></div></div>
   <div class="formbar"><button id="iV">Voltar</button>${pode ? '<button class="pri" id="iS">Salvar</button>' : ''}</div></div>`;
  // acidentes e incidentes: uma linha por tipo, com quantidade e área lado a lado
  function secAc([t, cs]) { return `<div class="sec"><h2>${t}</h2><div class="in"><div class="c12"><datalist id="lsAr"></datalist><div class="oc och"><span>Ocorrência</span><span>Quantidade</span><span>Área</span></div>${cs.map(([k, l]) => { const m = l.match(/^(.*?)(?: \((.*)\))?$/); return `<div class="oc"><label class="ocn" for="i_${k}">${m[1]}${m[2] ? `<small>${m[2]}</small>` : ''}${rN(k) ? `<small class="ocr">${rN(k)} com RIO</small>` : ''}</label><div class="f"><label class="ocm" for="i_${k}">Quantidade</label><input id="i_${k}" data-n="${k}" inputmode="numeric" autocomplete="off" value="${esc(fmtN(d[k]))}"></div>${IND_AREA[k] ? `<div class="f"><span class="lbl ocm">Área</span><div data-arc="${k}"></div></div>` : '<span class="hint ocs">Não pede área</span>'}</div>`; }).join('')}</div></div></div>`; }
  function secInd([t, cs]) { return `<div class="sec"><h2>${t}</h2><div class="in">${cs.map(([k, l, tp]) => `<div class="f c4"><label for="i_${k}">${l}</label><input id="i_${k}" data-n="${k}" inputmode="${tp ? 'decimal' : 'numeric'}" autocomplete="off" value="${esc(fmtN(d[k], tp))}">${k === 'horasTreino' ? `<span class="hint">${hc.length ? 'Somadas sozinhas no relatório, não inclua aqui:<br>' + hc.map(x => `${esc(x.nome)}: ${x.n} pessoa(s) × ${fmtN(x.h)} h = <b>${fmtN(x.t)} h</b>`).join('<br>') : 'Informe só os treinamentos que a própria empresa fez. Os da Romseg, o relatório soma sozinho.'}</span>` : ''}</div>`).join('')}</div></div>`; }
  // onde aconteceu: o campo Área abre quando a quantidade é maior que zero; com mais de uma área, a soma das áreas tem de dar o total
  d.areas = d.areas || {};
  const areasSug = [...new Set(regsEmp('indicador').flatMap(x => Object.values(x.dados.areas || {}).flat().map(a => a.area)).concat(regsEmp('comportamental').map(x => x.dados.setor)).map(x => String(x || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const vAr = k => { const v = numBR($('#i_' + k).value); return Number.isInteger(v) && v > 0 ? v : 0; };
  $('#lsAr').innerHTML = areasSug.map(x => `<option value="${esc(x)}">`).join('');
  const linA = k => {
    const v = vAr(k), cx = $(`[data-arc="${k}"]`);
    // passou do que tem RIO: a área do RIO fica como está e abre uma linha para o restante
    { const l = d.areas[k] || [], rc = rN(k), ex = l.find(x => x._r); if (rc) { if (ex) { const o = l.filter(x => x !== ex).reduce((a, x) => a + (+x.qtd || 0), 0); if (v > o) ex.qtd = v - o; else l.splice(l.indexOf(ex), 1); } else if (v > rc && l.length && l.every(x => x.area) && JSON.stringify(l.map(x => [norm(x.area), +x.qtd]).sort()) === JSON.stringify(rA(k).map(x => [norm(x.area), x.qtd]).sort())) l.push({ area: '', qtd: v - rc, _r: 1 }); } } if (v && !(d.areas[k] || []).length) d.areas[k] = [{ area: '', qtd: '' }];
    const l = v ? d.areas[k] : [{ area: '', qtd: '' }], n = l.length > 1; if (v && !n) l[0].qtd = v;
    cx.innerHTML = l.map((x, i) => `<div class="ocl"><input data-ar="${k}.${i}.area" list="lsAr" autocomplete="off" maxlength="80" aria-label="${IND_AREA[k]}: área${n ? ' ' + (i + 1) : ''}" placeholder="${v ? 'Onde aconteceu' : ''}" value="${esc(x.area)}"${v && pode ? '' : ' disabled'}>${n ? `<input class="ocq" data-ar="${k}.${i}.qtd" inputmode="numeric" aria-label="Quantidade na área ${i + 1}" placeholder="Qtd." value="${esc(x.qtd)}"${pode ? '' : ' disabled'}>${pode ? `<button type="button" class="sm dan" data-arx="${i}" aria-label="Remover área">✕</button>` : ''}` : ''}</div>`).join('') + (pode && v > 1 ? '<button type="button" class="lnk" data-arn>+ Outra área</button>' : '');
    cx.querySelectorAll('[data-ar]').forEach(el => el.oninput = () => { const [, i, c] = el.dataset.ar.split('.'); d.areas[k][+i][c] = el.value; if (c === 'qtd') delete d.areas[k][+i]._r; SUJO = true; });
    cx.querySelectorAll('[data-arx]').forEach(b => b.onclick = () => { d.areas[k].splice(+b.dataset.arx, 1); SUJO = true; linA(k); });
    const nv = cx.querySelector('[data-arn]'); if (nv) nv.onclick = () => { if (!n) d.areas[k][0].qtd = ''; d.areas[k].push({ area: '', qtd: '' }); SUJO = true; linA(k); $(`[data-ar="${k}.${d.areas[k].length - 1}.area"]`).focus(); };
  };
  // cada treinamento pode levar uma foto (sai no relatório) e um arquivo (lista de presença, certificado…)
  const ft = {};   // imagens já carregadas
  const anxT = (x, i) => `<div style="grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center">${x.foto || x._foto ? `${x._foto || ft[x.foto] ? `<img src="${x._foto || ft[x.foto]}" alt="Foto do treinamento" style="height:72px;border-radius:8px">` : '<span class="hint">Foto anexada</span>'}${pode ? `<button type="button" class="lnk dan" data-tfx="${i}">Remover foto</button>` : ''}` : pode ? `<label class="btn"><em class="i i-camera"></em> Foto<input type="file" accept="image/*" data-tf="${i}" hidden></label>` : ''}
    ${x.arq ? `<button type="button" class="lnk" data-tv="${i}"><em class="i i-clipe"></em> ${esc(x.arq.nome)}</button>${pode ? `<button type="button" class="lnk dan" data-tax="${i}">Remover arquivo</button>` : ''}` : x._arq ? `<span><em class="i i-clipe"></em> ${esc(x._arq.name)} <span class="hint">será enviado ao salvar</span></span><button type="button" class="lnk dan" data-tax="${i}">Remover arquivo</button>` : pode ? `<label class="btn"><em class="i i-clipe"></em> Arquivo<input type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png" data-ta="${i}" hidden></label>` : ''}</div>`;
  const poeFoto = async (i, f) => { busy(true, 'Preparando foto…'); try { d.treinos[i]._foto = 'data:image/jpeg;base64,' + await prepararFoto(f); d.treinos[i].foto = ''; SUJO = true; linT(); } catch (x) { toast(x.message, 5000); } finally { busy(false); } };
  const anxVelho = () => { if (!(S.versaoServ && S.versaoServ < 26)) return false; toast(ehCliente() ? 'Os anexos ainda estão sendo liberados. Tente mais tarde.' : 'Para anexar aqui, atualize antes o servidor (Código.gs, versão 26).', 6000); return true; };
  const linT = () => {
    $('#tL').innerHTML = d.treinos.map((x, i) => `<div class="desv tr2"><div class="f"><label>Treinamento</label><input data-t="${i}.nome" maxlength="120" value="${esc(x.nome)}"></div><div class="f"><label>Nº de pessoas</label><input data-t="${i}.qtd" inputmode="numeric" value="${esc(x.qtd)}"></div>${pode ? `<button type="button" class="sm dan" data-td="${i}" aria-label="Remover treinamento">✕</button>` : ''}${anxT(x, i)}</div>`).join('') + (pode ? '<button type="button" class="sm" id="tA">+ Adicionar treinamento</button>' : d.treinos.length ? '' : '<p class="hint">Nenhum informado.</p>');
    $$('[data-t]').forEach(el => el.oninput = () => { const [i, k] = el.dataset.t.split('.'); d.treinos[+i][k] = el.value; SUJO = true; });
    $$('[data-td]').forEach(b => b.onclick = () => { d.treinos.splice(+b.dataset.td, 1); SUJO = true; linT(); });
    $$('[data-tf]').forEach(el => el.onchange = () => { const f = el.files[0]; el.value = ''; if (f && !anxVelho()) poeFoto(+el.dataset.tf, f); });
    $$('[data-ta]').forEach(el => el.onchange = () => { const f = el.files[0], i = +el.dataset.ta; el.value = ''; if (!f || anxVelho()) return;
      if (!/\.(pdf|docx?|xlsx?|jpe?g|png)$/i.test(f.name)) return toast('Use PDF, Word, Excel, JPG ou PNG.', 5000);
      if (!navigator.onLine) return toast('Para anexar arquivos é preciso estar conectado. A foto pode ser anexada sem internet.', 6000); if (f.size > 10e6) return toast('O arquivo precisa ter até 10 MB.', 5000);
      d.treinos[i]._arq = f; SUJO = true; linT(); });
    $$('[data-tfx]').forEach(b => b.onclick = () => { const x = d.treinos[+b.dataset.tfx]; x.foto = ''; delete x._foto; SUJO = true; linT(); });
    $$('[data-tax]').forEach(b => b.onclick = () => { const x = d.treinos[+b.dataset.tax]; delete x.arq; delete x._arq; SUJO = true; linT(); });
    $$('[data-tv]').forEach(b => b.onclick = () => { const a = d.treinos[+b.dataset.tv].arq; verArquivo(a.chave, a.nome); });
    if ($('#tA')) $('#tA').onclick = () => { d.treinos.push({ nome: '', qtd: '' }); SUJO = true; linT(); $(`[data-t="${d.treinos.length - 1}.nome"]`).focus(); };
  };
  linT();
  // a lista é gravada na hora, sem depender do botão Salvar nem mexer no que já foi digitado
  const linF = () => { const emp = S.empresaId; $('#iFs').innerHTML = funSec(emp, mes, pode); if ($('#iFn')) $('#iFn').onclick = () => sairTela(() => { FQ = ''; funTela(mes); }); if ($('#uX')) $('#uX').onclick = () => funXls(emp, funLista(emp));
    if ($('#uI')) $('#uI').onchange = async e => { const a = e.target.files[0]; e.target.value = ''; if (a && !funVelho() && await funImporta(emp, a, mes) && $('#iFs')) linF(); }; };
  linF(); $('#iCp').onclick = () => sairTela(compLista);
  { const ch = d.treinos.map(x => x.foto).filter(Boolean); if (ch.length) obterMidias(ch).then(m => { Object.assign(ft, m); if ($('#tL') && d.treinos.some(x => m[x.foto]) && !$('#tL').contains(document.activeElement)) linT(); }).catch(() => { }); }
  Object.keys(IND_AREA).forEach(linA); $$('[data-n]').forEach(el => el.oninput = () => { SUJO = true; if (IND_AREA[el.dataset.n]) linA(el.dataset.n); }); $('#iO').oninput = () => { SUJO = true; };
  if (!pode) $$('#inF input,#inF select,#inF textarea').forEach(x => x.disabled = true);
  ligaVolta(indLista); $('#iV').onclick = () => sairTela(indLista);
  if ($('#iS')) $('#iS').onclick = async () => {
    for (const [k, l, tp] of IND_CAMPOS) {
      const el = $('#i_' + k), v = numBR(el.value);
      if (v === null || (!tp && v !== '' && !Number.isInteger(v))) { el.focus(); return toast(`Confira "${l}": use só números${tp ? ' (ex.: 1.250,50)' : ' inteiros'}.`, 5000); }
      d[k] = v;
    }
    { const f = ['fatais', 'comAfast', 'semAfast', 'incidentes', 'trajeto'].filter(k => d[k] !== '' && d[k] < rN(k));
      if (f.length && !(await confirma(`Há mais RIOs do que o informado: ${f.map(k => `${RIO_TP[k]}, ${d[k]} informado(s) e ${rN(k)} com RIO`).join('; ')}. Salvar assim mesmo?`, 'Salvar assim'))) return $('#i_' + f[0]) && $('#i_' + f[0]).focus(); }
    for (const k of Object.keys(IND_AREA)) {
      if (!(d[k] > 0)) { delete d.areas[k]; continue; }
      const l = (d.areas[k] || []).filter(x => String(x.area).trim() || (String(x.qtd).trim() && d.areas[k].length > 1)), foco = c => { const el = $(`[data-ar="${k}.${c}"]`); if (el) el.focus(); };
      if (!l.length || l.some(x => !String(x.area).trim())) { foco((d.areas[k] || []).findIndex(x => !String(x.area).trim()) + '.area'); return toast(`Informe a área de "${IND_AREA[k]}".`, 5000); }
      if (l.length === 1) l[0].qtd = d[k];
      if (l.some(x => !/^[1-9]\d{0,4}$/.test(String(x.qtd).trim())) || l.reduce((a, x) => a + +x.qtd, 0) !== d[k]) { foco('0.qtd'); return toast(`"${IND_AREA[k]}": a soma das áreas precisa dar ${fmtN(d[k])}.`, 6000); }
      d.areas[k] = l.map(x => ({ area: String(x.area).trim(), qtd: +x.qtd }));
    }
    d.treinos = d.treinos.filter(x => String(x.nome).trim() || String(x.qtd).trim());
    const rt = d.treinos.findIndex(x => !String(x.nome).trim() || !/^[1-9]\d{0,4}$/.test(String(x.qtd).trim()));
    if (rt >= 0) { linT(); return toast(`Preencha o nome e o número de pessoas do treinamento ${rt + 1}.`, 5000); }
    for (const x of d.treinos) if (x._arq) {   // um de cada vez: se um falhar, a tela continua aberta com o que falta
      if (!navigator.onLine) return toast('Sem internet para enviar o arquivo. Tente de novo ou remova o arquivo para salvar.', 6000);
      let a; try { a = await call('Enviando arquivo…', 'anexar', S.token, { indicador: S.empresaId, nome: x._arq.name, b64: await lerB64(x._arq) }); } catch (e) { return; }
      x.arq = { chave: a.chave, nome: a.nome }; delete x._arq;
    }
    for (const x of d.treinos) if (x._foto) { x.foto = await guardarMidia(x._foto.split(',')[1], 'image/jpeg', id); ft[x.foto] = x._foto; delete x._foto; }
    d.treinos = d.treinos.map(x => ({ nome: String(x.nome).trim(), qtd: +x.qtd, ...(x.foto ? { foto: x.foto } : {}), ...(x.arq ? { arq: x.arq } : {}) }));
    d.obs = $('#iO').value;
    await salvarRegistro('indicador', id, mes + '-01', d); SUJO = false;
    if (navigator.onLine) { busy(true, 'Enviando…'); await esperarSync(); busy(false); }
    const erro = S.fila.find(f => f.erro && f.obj && f.obj.id === id), f = faltaInd(d);
    toast(erro ? 'Não foi possível enviar: ' + erro.erro : (navigator.onLine ? 'Dados salvos' : 'Salvo no aparelho. Será enviado quando houver internet') + (f ? `. Ainda falta(m) ${f} informação(ões).` : '.') + (funFalta(S.empresaId, mes) ? ' Falta também a lista de funcionários do mês.' : ''), 5000); indLista();
  };
  window.scrollTo(0, 0);
}

/* ===================== RELATÓRIO MENSAL DE INDICADORES =====================
   Mesma diagramação do relatório mensal do Portal SMS, com a marca da Romseg e os dados de uma empresa.
   Taxas: nº × 1.000.000 ÷ horas trabalhadas, acumuladas no ano. Mês sem horas não entra na conta das taxas. */
const RP = { nav: '#1f4d3a', ac: '#007f68', gold: '#e0a100', blue: '#2f6fb3', red: '#c0392b', grey: '#e4eae7', txt: '#16241e', mut: '#5a6963' };
const RP_M = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const rpN = (v, d) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
const rpR = v => 'R$ ' + rpN(v, 2);
function rpNice(t) { const b = Math.pow(10, Math.floor(Math.log10(t / 4))), r = t / 4 / b, st = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * b; return { st, mx: Math.ceil(t / st) * st }; }
/* linhas (series) e barras (vals) no mesmo desenho */
function rpGraf(w, h, o) {
  const ml = o.ml || 46, mr = 16, mt = 20, mb = o.mb || 26, pw = w - ml - mr, ph = h - mt - mb, cats = o.cats || RP_M, n = cats.length, ser = o.series || [], lim = o.lim === '' || o.lim == null ? null : +o.lim;
  const tudo = ser.flatMap(s => s.v).concat(o.vals || [], (o.grupos || []).flatMap(s => s.v), o.pilha ? cats.map((_, i) => o.pilha.reduce((a, s) => a + (s.v[i] || 0), 0)) : []).filter(v => v != null).concat(lim == null ? [] : [lim]), nc = rpNice(Math.max(o.min || 1, ...tudo) * 1.18), st = o.int ? Math.ceil(nc.st) : nc.st, mx = Math.ceil(nc.mx / st - 1e-9) * st;   // int: contagem, sem fração no eixo
  const X = i => ml + pw * (i + .5) / n, Y = v => mt + ph - v / mx * ph, dec = st % 1 ? (st * 10 % 1 ? 2 : 1) : 0, fy = o.fy || (v => rpN(v, dec)), fv = o.fv || (v => rpN(v)); let g = '';
  const tx = (x, y, t, c, a, neg, extra) => `<text x="${x}" y="${y}" font-size="10" fill="${c}" text-anchor="${a}" ${neg ? 'font-weight="700"' : ''} ${extra || ''}>${esc(t)}</text>`;
  for (let v = 0; v <= mx + 1e-9; v += st) g += `<line x1="${ml}" x2="${w - mr}" y1="${Y(v)}" y2="${Y(v)}" stroke="${RP.grey}"/>` + tx(ml - 6, Y(v) + 3, fy(v), RP.mut, 'end');
  cats.forEach((c, i) => { g += o.rot ? tx(X(i), h - mb + 13, c, RP.mut, 'end', 0, `transform="rotate(-38 ${X(i)} ${h - mb + 13})"`) : tx(X(i), h - 8, c, RP.mut, 'middle'); });
  (o.vals || []).forEach((v, i) => { if (v == null) return; const bw = Math.min(54, pw / n * .55); if (v) g += `<rect x="${X(i) - bw / 2}" y="${Y(v)}" width="${bw}" height="${mt + ph - Y(v)}" rx="3" fill="${o.cor || RP.ac}"/>`; g += tx(X(i), Y(v) - 5, fv(v), RP.txt, 'middle', 1); });
  (o.grupos || []).forEach((s, k, gs) => s.v.forEach((v, i) => { if (v == null) return; const bw = Math.min(26, pw / n * .82 / gs.length), x = X(i) + (k - gs.length / 2) * bw; if (v) g += `<rect x="${x + .75}" y="${Y(v)}" width="${bw - 1.5}" height="${mt + ph - Y(v)}" rx="2" fill="${s.c}"/>`; g += tx(x + bw / 2, Y(v) - 5, fv(v), s.c, 'middle', 1); }));
  // barras empilhadas: o valor de cada parte dentro da barra (se não couber, logo acima dela) e o total em cima
  if (o.pilha) cats.forEach((_, i) => { if (o.pilha.every(s => s.v[i] == null)) return; const bw = Math.min(40, pw / n * .62); let t = 0; const fora = []; o.pilha.forEach(s => { const v = s.v[i] || 0; if (!v) return; const y1 = Y(t), y0 = Y(t + v); g += `<rect x="${X(i) - bw / 2}" y="${y0}" width="${bw}" height="${y1 - y0}" fill="${s.c}"/>`; if (y1 - y0 >= 13) g += tx(X(i), (y0 + y1) / 2 + 3.5, fv(v), '#fff', 'middle', 1); else fora.push([v, s.c]); t += v; }); if (fora.length && fora[0][0] === t) fora.length = 0; fora.forEach((q, j) => { g += tx(X(i), Y(t) - 5 - j * 12, fv(q[0]), q[1], 'middle', 1); }); g += tx(X(i), Y(t) - 5 - fora.length * 12, fv(t), RP.txt, 'middle', 1); });
  if (lim != null) g += `<line x1="${ml}" x2="${w - mr}" y1="${Y(lim)}" y2="${Y(lim)}" stroke="${RP.red}" stroke-width="1.5" stroke-dasharray="5 4"/>` + tx(w - mr, Y(lim) - 5, o.limTxt || 'limite ' + rpN(lim, lim % 1 ? 1 : 0), RP.red, 'end');
  ser.forEach((s, k) => { const p = s.v.map((v, i) => v == null ? null : [X(i), Y(v), v]).filter(Boolean); if (!p.length) return;
    if (s.area && p.length > 1) g += `<path d="M${p[0][0]},${mt + ph} ${p.map(q => 'L' + q[0] + ',' + q[1]).join(' ')} L${p[p.length - 1][0]},${mt + ph} Z" fill="${s.c}" opacity=".12"/>`;
    g += `<polyline fill="none" stroke="${s.c}" stroke-width="2.5" stroke-linejoin="round" points="${p.map(q => q[0] + ',' + q[1]).join(' ')}"/>` + p.map(q => `<circle cx="${q[0]}" cy="${q[1]}" r="3" fill="#fff" stroke="${s.c}" stroke-width="2"/>` + tx(q[0], q[1] + (k ? 16 : -9), s.f ? s.f(q[2]) : rpN(q[2], s.d || 0), s.c, 'middle', 1)).join(''); });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Arial,Helvetica,sans-serif">${g}</svg>`;
}
function rpHbar(itens, cor, vazio) {
  itens = itens.filter(x => x[1]); if (!itens.length) return `<p class="rpVz">${vazio}</p>`; const mx = Math.max(...itens.map(x => x[1]));
  return itens.map(x => `<div class="rpHb"><span>${esc(x[0].length > 30 ? x[0].slice(0, 29) + '…' : x[0])}</span><i style="width:${Math.max(1, x[1] / mx * 42)}%;background:${cor}"></i><b>${rpN(x[1])}</b></div>`).join('');
}
function rpPiramide(w, h, lv) {
  const n = lv.length, ph = h / n;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Arial,Helvetica,sans-serif">${lv.map((x, i) => { const y0 = i * ph, y1 = y0 + ph - 6, a = w / 2 * i / n, b = w / 2 * (i + 1) / n, c = w / 2;
    return `<path d="M${c - a},${y0} L${c + a},${y0} L${c + b},${y1} L${c - b},${y1} Z" fill="${x[1]}"/><text x="${c}" y="${y0 + ph * (i ? .56 : .76)}" font-size="${[9.5, 10, 11][i] || 12}" font-weight="700" fill="#fff" text-anchor="middle">${x[3]}</text>`; }).join('')}</svg>`;
}
/* junta os lançamentos do ano até o mês escolhido. null = não informado */
/* horas de treinamento que o relatório soma sozinho, no mês do término: pessoas que concluíram × carga horária.
   CIPA: processos com o treinamento concluído. Turmas da Romseg: com presenças confirmadas, a partir de HORAS_TURMA_DE (antes disso a empresa já informava essas horas).
   Turma do curso CIPA não entra se o processo da CIPA já lançou o treinamento no mesmo mês. Lançamentos de "já realizado" não entram. */
const HORAS_TURMA_DE = '2026-12';
const horasPortal = (emp, mes) => { const nC = r => r.dados.participantes.filter(p => r.cipa || p.ok).length, ev = eventosTr(emp).filter(r => fimTr(r.dados).slice(0, 7) === mes), cipa = ev.filter(r => r.cipa), cc = cursoCipa();
  return cipa.concat(ev.filter(r => r.dados.k === 'turma' && mes >= HORAS_TURMA_DE && !(cipa.length && cc && r.dados.cursoId === cc.id)))
    .map(r => ({ cipa: !!r.cipa, nome: r.cipa ? 'Treinamento da CIPA' : r.dados.curso, n: nC(r), h: +String(r.dados.carga || '').replace(',', '.') || 0 })).map(x => Object.assign(x, { t: x.n * x.h })).filter(x => x.t); };
function dadosRel(emp, mes) {
  const ano = mes.slice(0, 4), mi = +mes.slice(5), L = Array(12).fill(null);
  S.registros.filter(r => r.modulo === 'indicador' && !r.excluido && r.empresa === emp && String(r.dados.mes).slice(0, 4) === ano).forEach(r => { const i = +r.dados.mes.slice(5) - 1; if (i < mi) L[i] = r.dados; });
  const col = k => L.map(d => !d || d[k] === '' || d[k] == null ? null : +d[k]), D = { ano, mi, L };
  ['fatais', 'comAfast', 'semAfast', 'diasPerdidos', 'incidentes', 'trajeto', 'conformes', 'naoConformes', 'efetivo', 'horasTrab', 'horasTreino', 'custoEpi'].forEach(k => D[k] = col(k));
  D.hPortal = L.map((_, i) => i < mi ? horasPortal(emp, `${ano}-${String(i + 1).padStart(2, '0')}`).reduce((a, x) => a + x.t, 0) : 0);
  D.horasTreino = D.horasTreino.map((v, i) => D.hPortal[i] ? (v || 0) + D.hPortal[i] : v);   // as informadas no mês mais as da Romseg
  const dv = L.map((d, i) => i < mi ? desvMes(emp, `${ano}-${String(i + 1).padStart(2, '0')}`, d) : { tot: null, trat: null, l: [], n: 0 });
  D.desvios = dv.map(x => x.tot); D.desvTratados = dv.map(x => x.trat); D.comp = dv[mi - 1];
  D.soma = a => a.reduce((s, v) => s + (v || 0), 0);
  D.mesDe = a => a[mi - 1];
  D.pTrei = L.map((d, i) => D.horasTrab[i] && D.horasTreino[i] != null ? D.horasTreino[i] / D.horasTrab[i] * 100 : null);
  const okT = L.map((d, i) => D.pTrei[i] != null), hT = D.soma(D.horasTreino.map((v, i) => okT[i] ? v : 0)), hH = D.soma(D.horasTrab.map((v, i) => okT[i] ? v : 0)); D.pTreiAc = hH ? hT / hH * 100 : null;
  const grupo = f => { const o = {}; D.comp.l.forEach(x => { const k = f(x); if (k) o[k] = (o[k] || 0) + (+x.qtd || 0); }); return Object.keys(o).map(k => [k, o[k]]).sort((a, b) => b[1] - a[1]).slice(0, 9); };
  const cap = t => { t = String(t || '').trim(); return t && t[0].toUpperCase() + t.slice(1).toLowerCase(); };
  D.porCat = grupo(x => x.categoria); D.porEpi = grupo(x => cap(x.epi)); D.porSetor = grupo(x => cap(x.setor));
  // treinamentos do mês: os lançados no portal (turma com presença confirmada ou anterior ao portal) e os que a empresa informou
  const te = {}, poe = (nome, n, foto) => { nome = String(nome || '').trim(); if (!nome) return; const k = norm(nome).replace(/\s+/g, ' '); te[k] = te[k] || [nome, 0, '']; te[k][1] += n; if (foto && !te[k][2]) te[k][2] = foto; };
  if (perm().trei) eventosTr(emp).filter(r => fimTr(r.dados).slice(0, 7) === mes).forEach(r => poe(r.dados.curso, (r.dados.participantes || []).filter(p => r.dados.k === 'hist' || p.ok).length));
  ((L[mi - 1] || {}).treinos || []).forEach(x => poe(x.nome, +x.qtd || 0, x.foto));
  D.treinos = Object.values(te).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
  const dd = S.registros.filter(r => r.modulo === 'dds' && !r.excluido && ddsVale(r) && r.empresa === emp && r.dados.data.slice(0, 4) === ano && +r.dados.data.slice(5, 7) <= mi);
  const d1 = S.registros.filter(r => r.modulo === 'dds' && !r.excluido && ddsVale(r) && r.empresa === emp).map(r => r.dados.data.slice(0, 7)).sort()[0] || '9', porMes = l => L.map((_, i) => i < mi && `${ano}-${String(i + 1).padStart(2, '0')}` >= d1 ? l.filter(r => +r.dados.data.slice(5, 7) === i + 1).length : null); D.dds = porMes(soDds(dd)); D.camp = porMes(soCamp(dd)); D.temas = ddsTemas(dd.filter(r => r.dados.data.slice(0, 7) === mes));
  D.falta = L.slice(0, mi).map((d, i) => d ? faltaInd(d) ? RP_M[i] + ' (incompleto)' : '' : RP_M[i]).filter(Boolean);
  return D;
}
const CSS_REL = `<style>
 .rp{position:relative;background:#fff;width:793px;height:1121px;padding:38px 40px 50px;overflow:hidden;font-family:"Public Sans",Arial,sans-serif;color:#16241e;font-size:13px;line-height:1.35;text-align:left}.rp *{box-sizing:border-box}.rp{box-sizing:border-box}
 .rpTop{position:absolute;left:0;top:0;right:0;height:8px;background:#1f4d3a}.rpTop i{position:absolute;right:0;top:0;width:30%;height:8px;background:#00a383}
 .rpHd{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;border-bottom:1px solid #e4eae7;padding-bottom:12px;margin-bottom:16px}.rpLg{display:flex;align-items:center;gap:9px;flex:none;padding-top:4px}.rpLg img{height:36px}.rpLg img+img{height:24px}
 .rpEy{font-size:12px;color:#5a6963;font-weight:600}.rp h1{margin:4px 0 0;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:27px;color:#1f4d3a;line-height:1.2}.rp h1.sg{margin:14px 0 12px}
 .rpSb{margin:4px 0 0;color:#5a6963;font-size:12.5px}.rpRow{display:flex;gap:14px}.rpRow>.rpCard{min-width:0}
 .rpCard{border:1px solid #e4eae7;border-radius:12px;padding:12px 14px;margin-bottom:12px;overflow:hidden}.rpCt{font-size:13px;font-weight:600;color:#1f4d3a;margin-bottom:6px}
 .rpCh{display:flex;justify-content:space-between;align-items:center;margin-bottom:2px}.rpBig{font-family:Kanit,Arial,sans-serif;font-size:27px;font-weight:500}.rpBig small{font-size:12px;color:#5a6963}
 .rpKp{display:flex;gap:12px;margin-bottom:12px}.rpK{flex:1;background:#f3f7f5;border-radius:12px;padding:11px 14px;min-width:0}.rpK b{display:block;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:23px}.rpK span{display:block;font-size:12px;color:#46554f;font-weight:600}.rpK small{display:block;font-size:11.5px;color:#5a6963;margin-top:2px}
 .rpPt{width:100%;border-collapse:collapse}.rpPt th{font-size:12px;color:#5a6963;text-align:right;padding:6px;font-weight:600}.rpPt td{padding:10px 6px;border-bottom:1px solid #e4eae7;text-align:right;font-family:Kanit,Arial,sans-serif;font-size:21px;font-weight:500;color:#1f4d3a}.rpPt td:first-child{text-align:left;font-family:"Public Sans",Arial,sans-serif;font-size:13.5px;font-weight:600;color:#16241e}.rpPt i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:8px}.rpPt tr.hh td{font-size:16px}
 .rpHb{display:flex;align-items:center;gap:8px;font-size:12px;margin:6px 0}.rpHb span{width:44%;flex:none}.rpHb i{height:11px;border-radius:5px;display:block;flex:none}
 .rpLgd{font-size:12px;color:#5a6963;text-align:center}.rpLgd i{display:inline-block;width:10px;height:10px;border-radius:3px;margin:0 5px 0 14px}.rpVz{color:#5a6963;font-size:12.5px;margin:8px 0}
 .rpTb{width:100%;border-collapse:collapse;font-size:12px}.rpTb th{background:#1f4d3a;color:#fff;padding:6px 8px;font-weight:600;text-align:right}.rpTb td{padding:5px 8px;border-bottom:1px solid #edf1ef;text-align:right}.rpTb tr.tt td{font-weight:600;border-top:1px solid #1f4d3a}.rpTb th:first-child,.rpTb td:first-child{text-align:left}.rpTr td{vertical-align:middle;padding:7px 8px}.rpTr td:first-child{font-size:12.5px}.rpFo{width:112px;height:70px;margin:0 auto;border-radius:6px;background:#f3f7f5 center/cover no-repeat}
 .rpTo{margin-left:auto;margin-right:8px;font-size:11.5px;color:#5a6963;align-self:center}
 .rpAr{border-top:1px solid #dfe6e3;margin-top:8px;padding-top:8px}.rpAr p{margin:0 0 4px;font-size:12.5px;line-height:1.45;color:#2c3b35}
 .rpNt{font-size:11.5px;color:#5a6963;margin:0 0 8px}.rpFt{position:absolute;left:40px;right:40px;bottom:16px;display:flex;justify-content:space-between;font-size:11px;color:#5a6963;border-top:1px solid #e4eae7;padding-top:8px}
</style>`;
/* folhas A4 dos relatórios: cada página é [título, subtítulo, conteúdo] */
const rpFolhas = (e, nome, pags) => pags.map(([t, s, c], i) => `<section class="rp"><div class="rpTop"><i></i></div><div class="rpHd"><div><div class="rpEy">${nome} · ${esc(nomeEmp(e))}</div><h1>${t}</h1>${s ? `<p class="rpSb">${s}</p>` : ''}</div><div class="rpLg"><img src="img/simbolo.png" alt=""><img src="img/nome.png" alt="Romseg"></div></div>${c}<div class="rpFt"><span>${esc(e.razao || nomeEmp(e))}${e.cnpj ? ' · CNPJ ' + esc(e.cnpj) : ''}</span><span>Emitido em ${fmtD(hoje())} · página ${i + 1} de ${pags.length}</span></div></section>`).join('');
const CSS_ESQ = '<style>.rpEs th,.rpEs td{text-align:left!important;vertical-align:top}</style>';
const FOTOS_REL = {};   // fotos dos treinamentos já carregadas neste aparelho (null: não foi possível baixar)
function rpPaginas(emp, mes) {
  const D = dadosRel(emp, mes), e = empresa(emp) || {}, mi = D.mi, Mes = mesExt(mes).split(' ')[0], mL = Mes.toLowerCase(), W = 683, ate = a => a.map((v, i) => i < mi ? v : null), nd = '–';
  const v0 = (v, d) => v == null ? nd : rpN(v, d), pc = (a, b) => b ? rpN(a / b * 100) + '%' : nd, ult = a => { for (let i = mi - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };
  const kpi = (v, l, s, cor) => `<div class="rpK"><b style="color:${cor || RP.nav}">${v}</b><span>${l}</span>${s ? `<small>${s}</small>` : ''}</div>`;
  const pags = [], pag = (tit, sub, corpo) => pags.push([tit, sub, corpo]);
  // áreas de cada ocorrência, embaixo do gráfico a que se referem: no mês e no ano
  const arL = (ls, ks) => { const m = {}; let tot = 0, inf = 0; ls.forEach(d => ks.forEach(k => { tot += +(d && d[k]) || 0; ((d && d.areas || {})[k] || []).forEach(a => { const c = norm(a.area).replace(/\s+/g, ' ').trim(), q = +a.qtd || 0; if (!c || !q) return; inf += q; (m[c] = m[c] || [a.area, 0])[1] += q; }); }));
    if (!tot) return ''; let l = Object.values(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR')); if (l.length > 6) { const o = l.slice(5); l = l.slice(0, 5).concat([[`outras ${o.length} áreas`, o.reduce((a, x) => a + x[1], 0)]]); }
    if (tot > inf) l.push(['sem área informada', tot - inf]); return l.map(x => `${esc(x[0].length > 40 ? x[0].slice(0, 39) + '…' : x[0])} <b>${rpN(x[1])}</b>`).join(' · '); };
  const areasDe = (...ks) => { const a = arL(D.L.slice(0, mi), ks), m = arL([D.L[mi - 1]], ks); return a ? `<div class="rpAr">${m ? `<p><b>Áreas em ${mL}:</b> ${m}</p>` : ''}<p><b>Áreas no ano:</b> ${a}</p></div>` : ''; };
  const lv = [['Fatal', '#7a1f2b', D.fatais, 'FATAL'], ['Acidente com afastamento', '#c0392b', D.comAfast, 'C/ AFASTAMENTO'], ['Acidente sem afastamento', '#c96a12', D.semAfast, 'S/ AFASTAMENTO'], ['Incidentes', '#a87900', D.incidentes, 'INCIDENTES'], ['Desvios', '#2f6fb3', D.desvios, 'DESVIOS']];
  pag('Pirâmide de controle de risco', '', `<div class="rpRow" style="margin-top:40px;align-items:center"><div style="width:330px;flex:none">${rpPiramide(320, 430, lv)}</div><div style="flex:1"><table class="rpPt"><tr><th></th><th>${Mes}</th><th>Acumulado ${D.ano}</th></tr>${lv.map(x => `<tr><td><i style="background:${x[1]}"></i>${x[0]}</td><td>${v0(D.mesDe(x[2]))}</td><td>${rpN(D.soma(x[2]))}</td></tr>`).join('')}<tr class="hh"><td><i style="background:#9aa7b4"></i>Horas trabalhadas</td><td>${v0(D.mesDe(D.horasTrab))}</td><td>${rpN(D.soma(D.horasTrab))}</td></tr></table></div></div>${(x => x ? `<div class="rpCard" style="margin-top:40px"><div class="rpCt">Incidentes por área</div>${x}</div>` : '')(areasDe('incidentes'))}${D.falta.length ? `<p class="rpNt" style="margin-top:40px"><b>Meses sem dados ou incompletos: ${D.falta.join(', ')}.</b> Os acumulados consideram só o que foi informado.</p>` : ''}`);
  // fatais, CAF, SAF, dias perdidos e trajeto: número absoluto, mês a mês
  const qt = (t, serie, cor, ar, alt) => { const n = D.soma(serie), tem = serie.some(v => v != null); return `<div class="rpCard"><div class="rpCh"><span class="rpCt">${t}</span><span class="rpTo">total no ano</span><span class="rpBig" style="color:${n ? RP.red : tem ? RP.nav : RP.mut}">${tem ? rpN(n) : nd}</span></div>${rpGraf(W, alt || (ar.length > 420 ? 240 : 285), { vals: ate(serie), cor, min: 3, int: 1 })}${ar}</div>`; };
  // fatais (se houver no ano), com e sem afastamento: um quadro abaixo do outro, na mesma página; a altura do gráfico se ajusta às linhas de áreas
  { const q = [['Acidentes fatais', D.fatais, ['fatais']], ['Acidentes com afastamento (CAF)', D.comAfast, ['comAfast']], ['Acidentes sem afastamento (SAF)', D.semAfast, ['semAfast']]].slice(D.soma(D.fatais) ? 0 : 1).map(x => [x[0], x[1], areasDe(...x[2])]);
    const lin = q.reduce((n, x) => n + (x[2].match(/<p>.*?<\/p>/g) || []).reduce((a, p) => a + Math.ceil(p.replace(/<[^>]+>/g, '').length / 95), 0), 0), alt = Math.max(120, Math.min(300, Math.floor((895 - q.length * 92 - lin * 20) / q.length)));
    pag('Acidentes registrados', 'Número de acidentes por mês', q.map(x => qt(x[0], x[1], RP.red, x[2], alt)).join('')); }
  pag('Gravidade', 'Dias perdidos por mês', qt('Dias perdidos', D.diasPerdidos, RP.red, areasDe('diasPerdidos')) + `<h1 class="sg">Acidentes de trajeto</h1>` + qt('Nº de acidentes registrados', D.trajeto, RP.red, ''));
  const dA = D.soma(D.desvios), tA = D.soma(D.desvTratados), dM = D.mesDe(D.desvios), tM = D.mesDe(D.desvTratados);
  pag('Gerenciamento dos desvios', D.comp.n ? `${rpN(D.comp.n)} ${D.comp.n === 1 ? 'auditoria comportamental' : 'auditorias comportamentais'} e ${rpN(D.comp.pessoas)} ${D.comp.pessoas === 1 ? 'pessoa observada' : 'pessoas observadas'} em ${mL}` : D.comp.tot == null ? `Sem auditoria comportamental em ${mL}` : '', `<div class="rpKp">${kpi(rpN(dA), 'Desvios no ano')}${kpi(pc(tA, dA), 'Tratados no ano', rpN(tA) + ' de ' + rpN(dA))}${kpi(v0(dM), 'Desvios em ' + mL)}${kpi(tM == null ? nd : pc(tM, dM), 'Tratados no mês', tM == null ? 'não informado' : rpN(tM) + ' de ' + rpN(dM))}</div>
   <div class="rpCard"><div class="rpCt">Desvios detectados e tratados em ${D.ano}</div>${rpGraf(W, 280, { pilha: [{ v: ate(D.desvTratados), c: RP.ac }, { v: ate(D.desvios.map((v, i) => v == null || D.desvTratados[i] == null ? null : Math.max(0, v - D.desvTratados[i]))), c: RP.red }, { v: ate(D.desvios.map((v, i) => D.desvTratados[i] == null ? v : null)), c: '#9aa7b4' }], min: 3, int: 1 })}<div class="rpLgd"><i style="background:${RP.ac}"></i>Tratados<i style="background:${RP.red}"></i>Não tratados${D.desvios.some((v, i) => i < mi && v && D.desvTratados[i] == null) ? '<i style="background:#9aa7b4"></i>Tratamento não informado' : ''}</div></div>
   <div class="rpRow"><div class="rpCard" style="flex:1"><div class="rpCt">Por categoria em ${mL}</div>${rpHbar(D.porCat, RP.red, 'Sem desvios registrados no mês.')}</div><div class="rpCard" style="flex:1"><div class="rpCt">Desvios de EPI, por parte do corpo, em ${mL}</div>${rpHbar(D.porEpi, RP.red, 'Sem desvios de EPI no mês.')}</div></div>
   <div class="rpCard"><div class="rpCt">Por setor em ${mL}</div>${rpHbar(D.porSetor, RP.red, 'Sem desvios registrados no mês.')}</div>`);
  const cA = D.soma(D.conformes), nA = D.soma(D.naoConformes), cM = D.mesDe(D.conformes), nM = D.mesDe(D.naoConformes), pf = (c, n) => c + n ? rpN(c / (c + n) * 100, 1) + '%' : nd;
  pag('Inspeções de segurança', 'Itens conformes e não conformes por mês', `<div class="rpKp">${kpi(pf(cA, nA), 'Conformidade no ano')}${kpi(cM == null || nM == null ? nd : pf(cM, nM), 'Conformidade em ' + mL)}${kpi(rpN(nA), 'Itens não conformes no ano', v0(nM) + ' em ' + mL, nA ? RP.red : RP.nav)}</div>
   <div class="rpCard"><div class="rpCt">Itens conformes e não conformes em ${D.ano}</div>${rpGraf(W, 460, { pilha: [{ v: ate(D.conformes), c: RP.ac }, { v: ate(D.naoConformes), c: RP.red }], min: 3, int: 1 })}<div class="rpLgd"><i style="background:${RP.ac}"></i>Conformes<i style="background:${RP.red}"></i>Não conformes</div></div>`);
  // tabela de treinamentos: nome, pessoas e, se a empresa mandou, a foto (o arquivo anexado não sai no relatório)
  const totP = D.treinos.reduce((n, t) => n + t[1], 0), comF = D.treinos.some(t => FOTOS_REL[t[2]]), altT = t => FOTOS_REL[t[2]] ? 85 : 34;
  const tabTr = (l, tit) => `<div class="rpCard"><div class="rpCt">${tit}</div>${l.length ? `<table class="rpTb rpTr"><tr><th>Treinamento</th><th style="width:100px">Pessoas</th>${comF ? '<th style="width:140px;text-align:center">Foto</th>' : ''}</tr>${l.map(t => `<tr><td>${esc(t[0].length > 80 ? t[0].slice(0, 79) + '…' : t[0])}</td><td>${rpN(t[1])}</td>${comF ? `<td>${FOTOS_REL[t[2]] ? `<div class="rpFo" style="background-image:url(${FOTOS_REL[t[2]]})"></div>` : ''}</td>` : ''}</tr>`).join('')}${l[l.length - 1] === D.treinos[D.treinos.length - 1] ? `<tr class="tt"><td>Total de participações</td><td>${rpN(totP)}</td>${comF ? '<td></td>' : ''}</tr>` : ''}</table>` : '<p class="rpVz">Nenhum treinamento registrado no mês.</p>'}</div>`;
  const grT = []; { let h = 0, max = 350; D.treinos.forEach(t => { const a = altT(t) + (t[0].length > 48 ? 16 : 0); if (!grT.length || h + a > max) { if (grT.length) max = 790; grT.push([]); h = 0; } grT[grT.length - 1].push(t); h += a; }); }
  const p2 = v => v == null ? nd : rpN(v, 2) + '%', pM = D.mesDe(D.pTrei);
  pag('Capacitação', 'Horas de treinamento ÷ horas trabalhadas', `<div class="rpKp">${kpi(p2(pM), 'No mês')}${kpi(p2(D.pTreiAc), 'Acumulado de ' + D.ano)}${kpi(rpN(D.soma(D.horasTreino)), 'Horas de treinamento no ano', D.soma(D.hPortal) ? `inclui ${rpN(D.soma(D.hPortal))} h feitas com a Romseg` : '')}</div>
   <div class="rpCard">${rpGraf(W, 320, { vals: ate(D.pTrei), cor: RP.ac, min: 1, fy: v => rpN(v, 1) + '%', fv: v => rpN(v, 2) + '%', ml: 52 })}</div>
   ${tabTr(grT[0] || [], `Treinamentos realizados em ${mL}`)}`);
  grT.slice(1).forEach(l => pag('Capacitação', 'Continuação', tabTr(l, `Treinamentos realizados em ${mL} (continuação)`)));
  // DDS e campanhas: quantidade por mês e temas trabalhados no mês. Só sai se houver registro no ano
  if (D.soma(D.dds) + D.soma(D.camp)) { const g = rpGrupos(D.temas, t => 14 + 16 * Math.max(Math.ceil(t.tema.length / 42), Math.ceil(t.datas.length / 5)), 440, 830), tb = l => `<div class="rpCard"><div class="rpCt">Temas trabalhados em ${mL}</div>${l.length ? `<table class="rpTb"><tr><th>Tema</th><th style="width:90px">Tipo</th><th style="width:230px">Data</th></tr>${l.map(t => `<tr><td>${esc(t.tema)}</td><td>${t.tipo}</td><td>${t.datas.map(x => fmtD(x).slice(0, 5)).join(', ')}</td></tr>`).join('')}</table>` : '<p class="rpVz">Nenhum DDS ou campanha registrado no mês.</p>'}</div>`;
    pag('DDS e campanhas', 'Quantidade por mês e temas trabalhados', `<div class="rpKp">${kpi(v0(D.mesDe(D.dds)), 'DDS em ' + mL)}${kpi(rpN(D.soma(D.dds)), 'DDS no ano')}${kpi(v0(D.mesDe(D.camp)), 'Campanhas em ' + mL)}${kpi(rpN(D.soma(D.camp)), 'Campanhas no ano')}</div><div class="rpCard"><div class="rpCt">DDS e campanhas em ${D.ano}</div>${rpGraf(W, 270, { pilha: [{ v: ate(D.dds), c: RP.ac }, { v: ate(D.camp), c: RP.blue }], min: 3, int: 1 })}<div class="rpLgd"><i style="background:${RP.ac}"></i>DDS<i style="background:${RP.blue}"></i>Campanhas</div></div>${tb(g[0] || [])}`);
    g.slice(1).forEach(l => pag('DDS e campanhas', 'Continuação', tb(l))); }
  const eA = D.soma(D.custoEpi), eM = D.mesDe(D.custoEpi), efM = D.mesDe(D.efetivo), nE = D.custoEpi.filter(v => v != null).length;
  if (nE) pag('Investimento em EPI', 'Custo mensal informado pela empresa', `<div class="rpKp">${kpi(rpR(eA), 'No ano')}${kpi(eM == null ? nd : rpR(eM), 'Em ' + mL)}${kpi(nE ? rpR(eA / nE) : nd, 'Média mensal')}${kpi(eM != null && efM ? rpR(eM / efM) : nd, 'Por empregado em ' + mL)}</div>
   <div class="rpCard"><div class="rpCt">Custo por mês (R$)</div>${rpGraf(W, 400, { vals: ate(D.custoEpi), cor: RP.ac, ml: 60 })}</div>`);
  return { D, html: rpFolhas(e, `Relatório mensal de SST · ${mesExt(mes)}`, pags) };
}
let RELM = '';
function relMensal(mes) {
  if (!isAdm()) { toast('O relatório mensal é emitido só pelos administradores.', 5000); return indLista(); }
  if (ehCliente()) return indLista();
  const h = hoje().slice(0, 7), lim = mesLimite(), com = regsEmp('indicador').map(r => r.dados.mes).filter(m => m <= lim).sort(), ops = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(+lim.slice(0, 4), +lim.slice(5) - 1 - i, 1)).toISOString().slice(0, 7)).filter(m => m > addMeses(h + '-01', -24).slice(0, 7));
  RELM = mes || (ops.includes(com[com.length - 1]) ? com[com.length - 1] : addMeses(h + '-01', -1).slice(0, 7));
  { const ch = ((((S.registros.find(x => x.id === 'ind-' + S.empresaId + '-' + RELM && !x.excluido) || {}).dados || {}).treinos) || []).map(x => x.foto).filter(k => k && !FOTOS_REL[k]), eu = RELM, em = S.empresaId;
    if (ch.length && !relMensal.tentou) { busy(true, 'Abrindo fotos…'); relMensal.tentou = true; obterMidias(ch).then(m => Object.assign(FOTOS_REL, m)).catch(() => { }).finally(() => { busy(false); if (RELM === eu && S.empresaId === em) relMensal(eu); relMensal.tentou = false; }); return; } }
  VIEW = () => relMensal(RELM); SUJO = false; menu('empresa'); const { D, html } = rpPaginas(S.empresaId, RELM), tem = D.L.some(Boolean) || D.hPortal.some(Boolean) || D.desvios.some(v => v != null) || D.dds.concat(D.camp).some(Boolean);
  $('#view').innerHTML = topo('Relatório mensal') + `${lim > h ? '<p class="hint" style="margin-top:-8px">Empresa de simulação: aqui dá para lançar dados e ver relatórios de meses futuros.</p>' : ''}<div class="toolbar"><select id="rM" aria-label="Mês do relatório" style="flex:0 1 240px">${ops.map(m => `<option value="${m}" ${m === RELM ? 'selected' : ''}>${mesExt(m)}${com.includes(m) ? '' : ' (sem dados)'}</option>`).join('')}</select><div class="sp"></div>${tem ? '<button class="pri" id="rP"><em class="i i-doc"></em> Baixar PDF</button>' : ''}</div>
   ${tem && D.falta.length ? `<div class="aviso"><b>Dados que faltam:</b> ${D.falta.join(', ')}. O relatório sai com o que foi informado e avisa os meses que faltam.</div>` : ''}
   ${tem ? `<div id="rPg">${CSS_REL}${html}</div>` : `<div class="empty">Nenhum dado mensal lançado em ${RELM.slice(0, 4)} até este mês.<br><br><button class="pri" id="rL">Lançar dados</button></div>`}`;
  ligaVolta(indLista); $('#rM').onchange = ev => relMensal(ev.target.value); if ($('#rL')) $('#rL').onclick = indLista;
  if (tem) {
    const cabe = () => { const b = $('#rPg'); if (b) b.querySelectorAll('.rp').forEach(p => { p.style.zoom = Math.min(1, b.clientWidth / 793); p.style.marginBottom = '18px'; }); }; cabe(); window.onresize = cabe;
    $('#rP').onclick = () => pdfRel(html, 'Indicadores_' + RELM + '_' + nomeEmp(empresa(S.empresaId)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf');
  }
  window.scrollTo(0, 0);
}
/* uma página por vez: um desenho único com todas passaria do limite de memória do celular */
async function pdfRel(html, nome) {
  busy(true, 'Gerando PDF…'); const w = document.createElement('div');
  try {
    await libPdf(); w.style.cssText = 'position:fixed;left:-12000px;top:0;width:793px;background:#fff'; w.innerHTML = CSS_REL + html; document.body.appendChild(w);
    await Promise.all([...w.querySelectorAll('img')].map(i => i.complete ? 1 : new Promise(z => { i.onload = i.onerror = z; }))); if (document.fonts) await document.fonts.ready;
    const v = document.createElement('div'); v.textContent = '.'; const pdf = await html2pdf().set({ margin: 0, html2canvas: { scale: 1 }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } }).from(v).toPdf().get('pdf'), ps = [...w.querySelectorAll('.rp')], css = [...w.querySelectorAll('style')].map(x => x.outerHTML).join('');
    for (let i = 0; i < ps.length; i++) {
      $('#busyT').textContent = `Gerando PDF… página ${i + 1} de ${ps.length}`; const b = document.createElement('div'); b.innerHTML = css + ps[i].outerHTML; await Promise.all([...b.querySelectorAll('img')].map(x => x.decode ? x.decode().catch(() => { }) : 1));
      const cv = await html2pdf().set({ margin: 0, html2canvas: { scale: 2, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0, windowWidth: document.documentElement.clientWidth }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } }).from(b).toCanvas().get('canvas');
      pdf.addPage('a4', 'portrait'); pdf.addImage(cv.toDataURL('image/jpeg', .93), 'JPEG', 0, 0, 210, 210 * cv.height / cv.width);
    }
    pdf.deletePage(1); pdf.save(nome); toast('PDF baixado: ' + nome); return true;
  } catch (x) { toast(x.message || 'Erro ao gerar o PDF', 5000); return false; }
  finally { w.remove(); busy(false); }
}
/* ===================== PROCESSO DA CIPA (NR-5) ===================== */
/* Três tipos de registro no módulo "cipa":
   processo – uma gestão (etapas 1 a 6 e 8)
   urna     – cada aparelho que recebe votos (a lista de quem votou sobe na hora;
              os votos ficam só no aparelho e sobem juntos ao encerrar, para manter o sigilo)
   reuniao  – cada reunião da gestão (ata, deliberações e presença) */
const QUADRO_I = [ // [até nº de empregados, [efetivos, suplentes] por grau de risco 1..4]
  [19, [[0, 0], [0, 0], [0, 0], [0, 0]]], [29, [[0, 0], [0, 0], [1, 1], [1, 1]]], [50, [[0, 0], [0, 0], [1, 1], [2, 1]]],
  [80, [[0, 0], [1, 1], [2, 1], [3, 2]]], [100, [[1, 1], [1, 1], [2, 1], [3, 2]]], [120, [[1, 1], [2, 1], [2, 1], [4, 2]]],
  [140, [[1, 1], [2, 1], [3, 2], [4, 2]]], [300, [[1, 1], [3, 2], [4, 2], [4, 3]]], [500, [[2, 2], [4, 3], [5, 4], [5, 4]]],
  [1000, [[4, 3], [5, 4], [6, 4], [6, 5]]], [2500, [[5, 4], [6, 5], [8, 6], [9, 7]]], [5000, [[6, 5], [8, 6], [10, 8], [11, 8]]],
  [10000, [[8, 6], [10, 8], [12, 8], [13, 10]]]];
function dimCipa(n, grau) {
  n = +n || 0; const g = Math.min(4, Math.max(1, +grau || 1)) - 1;
  for (const [ate, v] of QUADRO_I) if (n <= ate) return { ef: v[g][0], su: v[g][1] };
  const extra = Math.ceil((n - 10000) / 2500), add = [[1, 1], [1, 1], [2, 2], [2, 2]][g], base = QUADRO_I[QUADRO_I.length - 1][1][g];
  return { ef: base[0] + extra * add[0], su: base[1] + extra * add[1] };
}
const CARGA_CIPA = { 1: 8, 2: 12, 3: 16, 4: 20 };
const CONTEUDO_CIPA = `a) estudo do ambiente, das condições de trabalho, bem como dos riscos originados do processo produtivo;
b) noções sobre acidentes e doenças relacionadas ao trabalho decorrentes das condições de trabalho e da exposição aos riscos existentes no estabelecimento e suas medidas de prevenção;
c) metodologia de investigação e análise de acidentes e doenças relacionadas ao trabalho;
d) princípios gerais de higiene do trabalho e de medidas de prevenção dos riscos;
e) noções sobre as legislações trabalhista e previdenciária relativas à segurança e saúde no trabalho;
f) noções sobre a inclusão de pessoas com deficiência e reabilitados nos processos de trabalho;
g) organização da CIPA e outros assuntos necessários ao exercício das atribuições da Comissão;
h) prevenção e combate ao assédio sexual e a outras formas de violência no trabalho.`;

/* ---------- números e datas por extenso (para as atas) ---------- */
const EXT_U = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const EXT_D = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const EXT_C = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
function extenso(n) {
  n = Math.floor(+n || 0);
  if (n < 20) return EXT_U[n];
  if (n < 100) return EXT_D[Math.floor(n / 10)] + (n % 10 ? ' e ' + EXT_U[n % 10] : '');
  if (n === 100) return 'cem';
  if (n < 1000) return EXT_C[Math.floor(n / 100)] + (n % 100 ? ' e ' + extenso(n % 100) : '');
  const m = Math.floor(n / 1000), r = n % 1000;
  return (m === 1 ? 'mil' : extenso(m) + ' mil') + (r ? (r < 100 || r % 100 === 0 ? ' e ' : ' ') + extenso(r) : '');
}
const MESES_EXT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const dataLonga = iso => { if (!iso) return '____ de __________ de ______'; const [y, m, d] = iso.split('-').map(Number); return `${d} de ${MESES_EXT[m - 1]} de ${y}`; };
const dataExtenso = iso => { if (!iso) return '____'; const [y, m, d] = iso.split('-').map(Number); return `${d === 1 ? 'primeiro' : extenso(d)} de ${MESES_EXT[m - 1]} de ${extenso(y)}`; };
const horaH = h => h ? h.replace(':', ':') + 'h' : '____h';

/* ---------- acesso aos registros ---------- */
const cipaRegs = tipo => regsEmp('cipa').filter(r => (r.dados.tipo || 'processo') === tipo);
const urnasDe = pid => S.registros.filter(r => r.modulo === 'cipa' && !r.excluido && r.dados.tipo === 'urna' && r.dados.proc === pid);
const reunioesDe = pid => S.registros.filter(r => r.modulo === 'cipa' && !r.excluido && r.dados.tipo === 'reuniao' && r.dados.proc === pid).sort((a, b) => (a.dados.data || '').localeCompare(b.dados.data || ''));
const setPath = (o, p, v) => { const k = p.split('.'); let x = o; k.slice(0, -1).forEach(c => { x = x[c] = x[c] || {}; }); x[k[k.length - 1]] = v; };
const getPath = (o, p) => p.split('.').reduce((x, c) => x == null ? '' : x[c], o) ?? '';
let PROC = null, CIPA_ETAPA = null;

function procBlank() {
  const e = empresa(S.empresaId) || {}, a = +hoje().slice(0, 4);
  return { tipo: 'processo', gestao: a + '/' + (a + 1), primeira: false, inicio: '', auto: { 'edital.data': hoje(), 'comEl.data': hoje() }, mandatoFim: '', empregados: '', grau: String(e.grau || ''), efetivos: '', suplentes: '', dimOk: false,
    comissao: [{ nome: '', funcao: '' }], comEl: { data: hoje(), pres: '', vice: '', rep: '' },   // comEl: documento que constitui a comissão eleitoral
    edital: { cidade: e.cidade || '', data: hoje(), eleicaoData: '', locais: [{ local: '', ini: '', fim: '' }], inscIni: '', inscFim: '', sindicato: '', inscLocal: 'setor de Recursos Humanos – RH', assNome: '', assCargo: '' },
    candidatos: [],
    eleicao: { local: '', mesaPres: '', mesaSec: '', presentes: '', prorrogada: false },
    resultado: null,
    posse: { data: '', hora: '', local: '', repLegal: '', presentes: '', empregador: [{ nome: '', tipo: 'Efetivo' }], presidente: '', vice: '', secretario: '', calendario: [] },
    treino: { ini: '', fim: '', carga: '', modalidade: 'Presencial', instrutor: '', local: '', conteudo: CONTEUDO_CIPA, presentes: {} } };
}
/* término do mandato em curso: vem do vencimento da CIPA no Controle de validades enquanto a eleição não foi apurada.
   Se a pessoa digitar outra data no processo (mandatoManual), vale a digitada. */
const vencCipa = emp => (validadesDe(emp).find(x => /^CIPA\b/i.test(x.doc.nome) && x.d && x.d.vencimento) || { d: {} }).d.vencimento || '';
/* na primeira CIPA não há mandato: conta do início do processo (nos processos antigos, sem esse campo, vale a data da comissão eleitoral ou do edital) */
const comMandato = (d, emp) => { if (d.primeira) return d.inicio ? d : Object.assign({}, d, { inicio: (d.comEl || {}).data || (d.edital || {}).data || '' }); const v = d.resultado || d.mandatoManual ? '' : vencCipa(emp); return v && v !== d.mandatoFim ? Object.assign({}, d, { mandatoFim: v }) : d; };
/* primeiro dia útil a partir de uma data: pula sábado, domingo e feriado nacional (na Bahia, também o 2 de julho). Feriado municipal não entra. */
function sextaSanta(a) { const c = a % 19, b = Math.floor(a / 100), d = a % 100, h = (19 * c + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30, l = (32 + 2 * (b % 4) + 2 * Math.floor(d / 4) - h - d % 4) % 7, m = Math.floor((c + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114; return addDias(`${a}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String(n % 31 + 1).padStart(2, '0')}`, -2); }
const ehFeriado = (iso, uf) => ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].includes(iso.slice(5)) || (uf === 'BA' && iso.slice(5) === '07-02') || iso === sextaSanta(+iso.slice(0, 4));
function diaUtil(iso, uf) { while ([0, 6].includes(new Date(iso + 'T12:00').getDay()) || ehFeriado(iso, uf)) iso = addDias(iso, 1); return iso; }
/* prazos da NR-5 contados do término do mandato em curso.
   Convocação: 60 dias (5.5.1). O edital é o que convoca, por isso usa o mesmo prazo (os 45 dias eram do texto antigo).
   Eleição: 30 dias (5.5.3, "f"). Posse: primeiro dia útil após o término (5.4.7).
   Na primeira CIPA não há mandato anterior e a norma não fixa essas datas: o cronograma conta do início do processo (d.inicio).
   É previsão do portal, por isso não gera aviso de descumprimento da NR-5. */
const PRI = { edital: 7, eleicao: 30, posse: 60 };
function prazosCipa(d, emp) {
  if (d.primeira) { const i = d.inicio; return dataOk(i) ? { conv: addDias(i, PRI.edital), edital: addDias(i, PRI.edital), eleicao: addDias(i, PRI.eleicao), posse: diaUtil(addDias(i, PRI.posse), (empresa(emp || S.empresaId) || {}).uf) } : null; }
  const f = d.mandatoFim; if (!f) return null;
  return { conv: addDias(f, -60), edital: addDias(f, -60), eleicao: addDias(f, -30), posse: diaUtil(addDias(f, 1), (empresa(emp || S.empresaId) || {}).uf) };
}
const nomeCand = (d, id) => ((d.candidatos || []).find(c => c.id === id) || {}).nome || '';
/* membros da gestão: eleitos (empregados) e indicados (empregador) */
function membrosCipa(d) {
  const out = [], r = d.resultado;
  if (r) { r.efetivos.forEach((id, i) => out.push({ nome: nomeCand(d, id), rep: 'Empregados', tipo: 'Efetivo', ord: i + 1 })); r.suplentes.forEach((id, i) => out.push({ nome: nomeCand(d, id), rep: 'Empregados', tipo: 'Suplente', ord: i + 1 })); }
  (d.posse.empregador || []).filter(x => x.nome).forEach(x => out.push({ nome: x.nome, rep: 'Empregador', tipo: x.tipo }));
  const po = d.posse, marca = (nome, rep, cargo) => { const m = nome && out.find(x => x.nome === nome && x.rep === rep); if (m) m.cargo = cargo; };
  marca(po.presidente, 'Empregador', 'Presidente'); marca(po.vice, 'Empregados', 'Vice-presidente');
  return out;
}
/* representação, efetivo ou suplente e, quando houver, o cargo na CIPA */
const repMembro = m => `${esc(m.rep)} · ${esc(m.tipo)}${m.cargo ? ` · <b>${m.cargo}</b>` : ''}`;
/* ---------- estabilidade (garantia provisória de emprego) ----------
   Eleitos, efetivos e suplentes: do registro da candidatura até 1 ano após o fim do mandato (ADCT, art. 10, II, "a"; NR-5, 5.4.12).
   Inscritos em eleição ainda não apurada: garantia de emprego até a eleição (NR-5, 5.5.3, "d").
   Os indicados pelo empregador não têm essa garantia. */
function prazoEstab(d) {
  const po = (d.posse || {}).data; if (!po) return null;
  const fim = addDias(addMeses(po, 12), -1); return { fim, ate: addMeses(fim, 12) };
}
function estaveisCipa(empId) {
  const h = hoje(), eleitos = {}, inscritos = [];
  S.registros.filter(r => r.modulo === 'cipa' && !r.excluido && r.empresa === empId && (r.dados.tipo || 'processo') === 'processo').forEach(r => {
    const d = r.dados, res = d.resultado, pz = prazoEstab(d);
    const base = c => ({ nome: c.nome, funcao: [c.funcao, c.setor].filter(Boolean).join(' · '), gestao: d.gestao, primeira: d.primeira, ini: c.inscricao || (d.edital || {}).inscIni || '' });
    if (!res) { (d.candidatos || []).filter(c => c.nome).forEach(c => inscritos.push(Object.assign(base(c), { cond: 'Candidato(a) inscrito(a)', eleicao: (d.edital || {}).eleicaoData || '' }))); return; }
    if (pz && pz.ate < h) return;   // prazo já terminou
    const fr = res.efetivos.length ? freqCipa(Object.assign({ posse: {} }, d), reunioesDe(r.id)) : [];
    const poe = (id, cond) => { const c = (d.candidatos || []).find(x => x.id === id); if (!c || !c.nome) return;
      const x = Object.assign(base(c), { cond, fim: pz ? pz.fim : '', ate: pz ? pz.ate : '', perdeu: fr.some(m => m.nome === c.nome && m.tipo === 'Efetivo' && m.faltas > 4) }), k = normNome(c.nome), a = eleitos[k];
      if (!a || (x.ate || '9') > (a.ate || '9')) eleitos[k] = Object.assign(x, a && a.ini && (!x.ini || a.ini < x.ini) ? { ini: a.ini } : {}); };
    res.efetivos.forEach((id, i) => poe(id, `${i + 1}º Efetivo eleito`)); res.suplentes.forEach((id, i) => poe(id, `${i + 1}º Suplente eleito`));
  });
  const man = cipReg(empId); if (man) { const p = man.dados.posse, fim = fimMand(p), ate = addMeses(fim, 12); if (ate >= h) man.dados.l.filter(x => x.rep === 'Empregados').forEach(x => { const k = normNome(x.nome); if (!eleitos[k] || (eleitos[k].ate || '9') < ate) eleitos[k] = { nome: x.nome, funcao: x.funcao || '', gestao: gestaoDe(p), ini: '', cond: x.tipo + ' eleito', fim, ate }; }); }
  const sup = x => /Suplente/.test(x.cond) ? 1 : 0;
  return { eleitos: Object.values(eleitos).sort((a, b) => (b.gestao || '').localeCompare(a.gestao || '') || sup(a) - sup(b) || a.cond.localeCompare(b.cond, 'pt-BR', { numeric: true })), inscritos };
}
/* ---------- cipistas atuais ----------
   Vêm do processo da CIPA (eleitos e indicados, enquanto o mandato vale). Para a empresa que fez a eleição antes do portal, vêm da lista informada
   em "Listar cipistas atuais": um registro por empresa, cipistas-<empresa>, com { tipo: 'cipistas', posse, treino, l: [{ nome, funcao, rep, tipo, cargo, fez }] }.
   São eles, e só eles, que precisam do treinamento de CIPA na matriz (baseTr). */
const cipReg = emp => S.registros.find(r => r.id === 'cipistas-' + emp && r.modulo === 'cipa' && !r.excluido);
const fimMand = posse => addDias(addMeses(posse, 12), -1);
function cipistasDe(emp) {
  const h = hoje(), m = new Map(), man = cipReg(emp), poe = (x, de) => { const k = chNome(x.nome); if (k && !m.has(k)) m.set(k, Object.assign({}, x, de)); };
  const ps = S.registros.filter(r => r.modulo === 'cipa' && !r.excluido && r.empresa === emp && (r.dados.tipo || 'processo') === 'processo' && r.dados.resultado).sort((a, b) => ((b.dados.posse || {}).data || '9').localeCompare((a.dados.posse || {}).data || '9'));
  ps.forEach(r => { const d = Object.assign({ candidatos: [] }, r.dados, { posse: r.dados.posse || {} }), pz = prazoEstab(d); if (pz && pz.fim < h) return;
    membrosCipa(d).forEach(x => poe(Object.assign({ funcao: x.rep === 'Empregados' ? (d.candidatos.find(c => c.nome === x.nome) || {}).funcao || '' : '' }, x), { gestao: d.gestao, primeira: d.primeira, fim: pz ? pz.fim : '', proc: r.id })); });
  // a lista informada vale até o fim do mandato dela ou até a posse de uma gestão feita no portal
  const vale = man && fimMand(man.dados.posse) >= h && !ps.some(r => { const p = (r.dados.posse || {}).data; return p && p > man.dados.posse && p <= h; });
  if (vale) man.dados.l.forEach(x => poe(x, { gestao: gestaoDe(man.dados.posse), fim: fimMand(man.dados.posse), lista: true }));
  return { m, l: [...m.values()], vale: !!vale, proc: ps.some(r => (r.dados.posse || {}).data && prazoEstab(r.dados).fim >= h) };
}
const gestaoDe = posse => posse.slice(0, 4) + '/' + (+posse.slice(0, 4) + 1);
function blocoCipistas() {
  const c = cipistasDe(S.empresaId), man = cipReg(S.empresaId), pode = !c.proc && (man ? podeEditar(man) : perm().lancar), bot = pode ? `<button class="${c.l.length ? '' : 'pri'}" id="bCip"><em class="i i-cipa"></em> ${c.vale ? 'Alterar a lista' : 'Listar cipistas atuais'}</button>` : '';
  if (!c.l.length) return `<div class="aviso" style="margin-top:20px"><b>${man ? 'O mandato dos cipistas informados já terminou.' : 'Esta empresa já tem CIPA, com a eleição feita antes do portal?'}</b> Liste os cipistas atuais: são eles que vão aparecer com o treinamento de CIPA obrigatório na matriz.${bot ? `<div style="margin-top:12px">${bot}</div>` : ''}</div>`;
  return `<div class="grp">Cipistas atuais</div><div style="overflow:auto"><table class="list"><thead><tr><th>Nome</th><th>Representação</th><th class="hide-m">Mandato até</th></tr></thead><tbody>${c.l.map(x => `<tr><td><b>${esc(x.nome)}</b>${x.funcao ? `<br><span class="hint">${esc(x.funcao)}</span>` : ''}</td><td>${repMembro(x)}<br><span class="hint">${esc(rotG(x))}${x.lista ? ' · informado na lista' : ''}</span></td><td class="hide-m">${fmtD(x.fim) || 'A definir na posse'}</td></tr>`).join('')}</tbody></table></div>
   <div class="toolbar" style="margin-top:12px">${bot}<span class="hint">Só eles precisam do treinamento de CIPA na matriz.</span></div>`;
}
/* janela para informar a CIPA de quem fez a eleição antes do portal */
function cipistasForm(emp, volta) {
  const r = cipReg(emp), cc = cursoCipa(), b = perm().trei ? baseTr(emp) : null, venc = vencCipa(emp), gente = new Map((b ? b.pessoas.filter(p => !b.foraP(p)) : funLista(emp)).map(p => [chNome(p.nome), p]));
  const TP = [['Empregados', 'Efetivo', 'Eleito · Efetivo'], ['Empregados', 'Suplente', 'Eleito · Suplente'], ['Empregador', 'Efetivo', 'Indicado · Efetivo'], ['Empregador', 'Suplente', 'Indicado · Suplente']], novo = (nome = '', funcao = '') => ({ nome, funcao, rep: 'Empregados', tipo: 'Efetivo', cargo: '', fez: true });
  const d = r ? JSON.parse(JSON.stringify(r.dados)) : { posse: venc ? addMeses(addDias(venc, 1), -12) : '', treino: '', l: b && cc ? b.pessoas.filter(p => !b.foraP(p) && (p.mais || []).includes(cc.id)).map(p => novo(p.nome, p.cargo)) : [] };
  if (!d.l.length) d.l = [novo(), novo()];
  dialogo(`<h3 style="margin-top:0">Listar cipistas atuais</h3><p class="hint">${esc(nomeEmp(empresa(emp)))}. Para a eleição feita antes do portal. Inclua os eleitos e os indicados pela empresa, efetivos e suplentes.</p>
   <div class="duo"><div class="f"><label for="cP">Data da posse *</label><input type="date" id="cP" value="${esc(d.posse)}"><span class="hint" id="cPf"></span></div><div class="f"><label for="cT">Término do treinamento de CIPA</label><input type="date" id="cT" max="${hoje()}" value="${esc(d.treino)}"><span class="hint">Em branco se ainda não fizeram.</span></div></div>
   <datalist id="cNl">${[...gente.values()].map(p => `<option value="${esc(p.nome)}">`).join('')}</datalist><div id="cL"></div><button type="button" class="sm" id="cA" style="margin-top:12px">+ Incluir cipista</button>
   <div class="dlgbar"><button id="cX">Cancelar</button><button class="pri" id="cO">Salvar lista</button></div>`, fim => {
    const fimT = () => { const v = $('#cP').value; $('#cPf').textContent = v ? `Mandato até ${fmtD(fimMand(v))}` : venc ? '' : 'O mandato é de 1 ano.'; }, temT = () => !!$('#cT').value;
    const des = () => { $('#cL').innerHTML = d.l.map((x, i) => `<div class="cipl"><div class="f"><label for="cN${i}">Nome completo</label><input id="cN${i}" data-c="${i}.nome" list="cNl" autocomplete="off" maxlength="100" value="${esc(x.nome)}"></div><div class="duo"><div class="f"><label for="cR${i}">Representação</label><select id="cR${i}" data-c="${i}.r">${TP.map(([a, t, n], k) => `<option value="${k}" ${x.rep === a && x.tipo === t ? 'selected' : ''}>${n}</option>`).join('')}</select></div><div class="f"><label for="cC${i}">Cargo na CIPA</label><select id="cC${i}" data-c="${i}.cargo">${['', 'Presidente', 'Vice-presidente'].map(c => `<option value="${c}" ${x.cargo === c ? 'selected' : ''}>${c || 'Membro'}</option>`).join('')}</select></div></div>
       <div class="cipr"><label class="hint" ${temT() ? '' : 'hidden'}><input type="checkbox" data-c="${i}.fez" ${x.fez ? 'checked' : ''}> Fez o treinamento</label><button type="button" class="lnk dan" data-cx="${i}">Remover</button></div></div>`).join('');
      $$('#cL [data-c]').forEach(el => el.oninput = el.onchange = () => { const [i, k] = el.dataset.c.split('.'), x = d.l[+i]; if (k === 'r') [x.rep, x.tipo] = TP[+el.value]; else if (k === 'fez') x.fez = el.checked; else x[k] = el.value; if (k === 'nome') { const p = gente.get(chNome(el.value)); x.funcao = p ? p.cargo || '' : ''; } });
      $$('#cL [data-cx]').forEach(el => el.onclick = () => { d.l.splice(+el.dataset.cx, 1); des(); }); };
    des(); fimT(); $('#cP').onchange = fimT; $('#cT').onchange = des; $('#cA').onclick = () => { d.l.push(novo()); des(); $('#cN' + (d.l.length - 1)).focus(); }; $('#cX').onclick = () => fim();
    $('#cO').onclick = async () => {
      const posse = $('#cP').value, treino = $('#cT').value, l = d.l.map(x => ({ nome: String(x.nome).replace(/\s+/g, ' ').trim(), funcao: x.funcao || '', rep: x.rep, tipo: x.tipo, cargo: x.cargo || '', fez: !!(treino && x.fez) })).filter(x => x.nome);
      if (!dataOk(posse)) return toast('Informe a data da posse.'); if (posse > hoje()) return toast('A posse não pode ser futura. Para a próxima gestão, use "Novo processo eleitoral".', 5000); if (fimMand(posse) < hoje()) return toast(`Esse mandato terminou em ${fmtD(fimMand(posse))}. Confira a data da posse.`, 6000);
      if (treino && (!dataOk(treino) || treino > hoje())) return toast('A data do treinamento não pode ser futura.'); if (!l.length) return toast('Inclua pelo menos um cipista.');
      const rep = l.find((x, i) => l.findIndex(y => chNome(y.nome) === chNome(x.nome)) !== i); if (rep) return toast(`${rep.nome} está repetido(a) na lista.`, 4000);
      for (const [c, q, t] of [['Presidente', 'Empregador', 'indicado pela empresa'], ['Vice-presidente', 'Empregados', 'eleito pelos empregados']]) { const y = l.filter(x => x.cargo === c); if (y.length > 1) return toast(`Há mais de um ${c.toLowerCase()}.`); if (y.length && y[0].rep !== q) return toast(`Pela NR-5, o ${c.toLowerCase()} é ${t}. Confira a representação de ${y[0].nome}.`, 6000); }
      const sem = gente.size ? l.filter(x => !gente.has(chNome(x.nome))) : [];
      fim(); if (sem.length && !(await confirma(`${sem.map(x => x.nome).join(', ')}: ${sem.length === 1 ? 'este nome não está' : 'estes nomes não estão'} na matriz desta empresa. Confira se ${sem.length === 1 ? 'foi escrito' : 'foram escritos'} igual à lista de funcionários. Salvar assim mesmo?`, 'Salvar assim'))) { d.l = l; d.posse = posse; d.treino = treino; return cipistasForm(emp, volta); }
      await salvarRegistro('cipa', 'cipistas-' + emp, posse, { tipo: 'cipistas', posse, treino, l }, emp); toast('Lista de cipistas salva'); volta();
    };
  });
}
const txtAte = x => x.ate ? fmtD(x.ate) : '1 ano após o fim do mandato (informe a data da posse)';
function blocoEstab() {
  const { eleitos, inscritos } = estaveisCipa(S.empresaId); if (!eleitos.length && !inscritos.length) return '';
  return `<div class="grp">Empregados com garantia de emprego</div><div style="overflow:auto"><table class="list"><thead><tr><th>Empregado</th><th>Condição</th><th class="hide-m">Início</th><th>Garantia até</th></tr></thead><tbody>
   ${eleitos.map(x => `<tr><td><b>${esc(x.nome)}</b><br><span class="hint">${esc(x.funcao)}</span></td><td>${esc(x.cond)}<br><span class="hint">${esc(rotG(x))}</span>${x.perdeu ? '<br><span class="tag s-ab" style="white-space:normal">Mais de 4 faltas: confirme a situação com o jurídico</span>' : ''}</td><td class="hide-m">${fmtD(x.ini) || '—'}</td><td><b>${txtAte(x)}</b></td></tr>`).join('')}
   ${inscritos.map(x => `<tr><td><b>${esc(x.nome)}</b><br><span class="hint">${esc(x.funcao)}</span></td><td>${esc(x.cond)}<br><span class="hint">${esc(rotG(x))}</span></td><td class="hide-m">${fmtD(x.ini) || '—'}</td><td><b>Até a eleição${x.eleicao ? ' (' + fmtD(x.eleicao) + ')' : ''}</b></td></tr>`).join('')}
   </tbody></table></div>${eleitos.length ? '<div class="toolbar" style="margin-top:12px"><button data-estab><em class="i i-escudo"></em> Comunicado de garantia de emprego (PDF)</button></div>' : ''}
   <p class="hint">Vale para os eleitos pelos empregados, efetivos e suplentes. Os indicados pelo empregador não têm essa garantia.</p>`;
}
function ligaEstab() { $$('[data-estab]').forEach(b => b.onclick = () => comunicadoEstab()); }

/* a primeira CIPA da empresa não tem gestão: nas telas e nos documentos sai "Primeira CIPA". O campo d.gestao continua só para ordenar */
const rotG = d => d.primeira ? 'Primeira CIPA' : 'Gestão ' + (d.gestao || ''), titG = d => d.primeira ? 'Primeira CIPA' : 'CIPA – Gestão ' + (d.gestao || ''), elG = d => d.primeira ? 'primeira CIPA' : titG(d);
/* situação de cada etapa: ok / and (em andamento) / atr (atrasada) / '' (não iniciada) */
function etapasCipa(d, reus) {
  const h = hoje(), p = prazosCipa(d) || {}, ed = d.edital || {}, res = d.resultado, po = d.posse || {};
  const st = [];
  st.push(d.dimOk && (d.primeira ? d.inicio : d.mandatoFim) && (d.comissao || []).some(c => c.nome) ? 'ok' : (p.conv && p.conv < h ? 'atr' : 'and'));
  st.push(editalOk(d) ? 'ok' : p.edital && p.edital < h ? 'atr' : st[0] === 'ok' ? 'and' : '');
  st.push((d.candidatos || []).length && (res || (ed.inscFim && ed.inscFim < h)) ? 'ok' : (d.candidatos || []).length ? 'and' : ed.inscIni && ed.inscIni < h ? 'atr' : '');
  st.push(res ? 'ok' : (d.urnasAbertas ? 'and' : ed.eleicaoData && ed.eleicaoData < h ? 'atr' : ''));
  st.push(res ? 'ok' : '');
  const tr = d.treino || {}, limTr = d.primeira ? po.data && addDias(po.data, 30) : po.data || p.posse;   // antes da posse; na primeira CIPA, até 30 dias depois (NR-5, 5.7.1)
  st.push(tr.concluidoEm ? 'ok' : res && limTr && limTr < h ? 'atr' : res ? 'and' : '');
  st.push(po.data && po.presidente && po.vice ? 'ok' : res ? (p.posse && p.posse < h ? 'atr' : 'and') : '');
  st.push((d.estab || {}).em ? 'ok' : res && po.data ? 'and' : '');
  const cal = po.calendario || [], feitas = (reus || []).filter(r => r.dados.ata).length;
  st.push(!cal.length ? '' : feitas >= cal.length ? 'ok' : cal.some(c => c.data < h && !(reus || []).some(r => r.dados.data === c.data && r.dados.ata)) ? 'atr' : 'and');
  return st;
}
const ETAPAS_CIPA = ['Dados do processo', 'Edital de convocação', 'Inscrição dos candidatos', 'Eleição (votação eletrônica)', 'Apuração', 'Treinamento', 'Posse', 'Comunicado de garantia de emprego', 'Reuniões e frequência'];
const TAG_ET = { ok: ['s-ok', 'Concluída'], and: ['s-pe', 'Em andamento'], atr: ['s-nc', 'Atrasada'], '': ['s-na', 'Não iniciada'] };

/* ---------- lista de gestões ---------- */
function cipaLista() {
  VIEW = cipaLista; SUJO = false; modAt('cipa'); PROC = null;
  const ps = cipaRegs('processo').sort((a, b) => (b.dados.gestao || '').localeCompare(a.dados.gestao || '') || (b.criado || '').localeCompare(a.criado || ''));
  $('#view').innerHTML = topo('CIPA') + `
   <div class="toolbar"><div style="flex:1" class="hint">Processo eleitoral, posse, reuniões e treinamento conforme a NR-5.</div>${perm().lancar ? '<button class="pri" id="bNovo">+ Novo processo eleitoral</button>' : ''}</div>
   ${ps.length ? ps.map(r => { const d = comMandato(r.dados, r.empresa), et = etapasCipa(d, reunioesDe(r.id)), feitas = et.filter(x => x === 'ok').length, atr = et.filter(x => x === 'atr').length;
     return `<button class="tile solto" data-p="${esc(r.id)}"><div class="ic"><em class="i i-cipa"></em></div><div style="flex:1"><b>${esc(titG(d))}</b>
      <span>${feitas} de ${ETAPAS_CIPA.length} etapas concluídas${d.resultado ? ' · ' + d.resultado.efetivos.length + ' efetivo(s) eleito(s)' : ''}${d.posse && d.posse.data ? ' · posse em ' + fmtD(d.posse.data) : ''}</span>
      <div class="cbar">${et.map(x => `<i class="${x}"></i>`).join('')}</div></div>${atr ? `<i class="badge">${atr} etapa(s) atrasada(s)</i>` : ''}${SETA}</button>`; }).join('')
    : '<div class="empty">Nenhum processo da CIPA para esta empresa.</div>'}${blocoCipistas()}${blocoEstab()}`;
  ligaVolta(); ligaEstab(); if ($('#bCip')) $('#bCip').onclick = () => cipistasForm(S.empresaId, cipaLista);
  if ($('#bNovo')) $('#bNovo').onclick = () => cipaProc(null);
  $$('[data-p]').forEach(b => b.onclick = () => cipaProc(b.dataset.p));
  window.scrollTo(0, 0);
}
async function carregaProc(id) {
  const r = S.registros.find(x => x.id === id);
  const d = Object.assign(procBlank(), { comEl: { data: '', pres: '', vice: '', rep: '' } }, JSON.parse(JSON.stringify(r.dados)));
  ['edital', 'eleicao', 'posse', 'treino'].forEach(k => d[k] = Object.assign(procBlank()[k], d[k] || {}));
  d.inicio = comMandato(d).inicio; d.auto = Object.assign({}, r.dados.auto);
  d.id = r.id; d._reg = { criadoPor: r.criadoPor, criadoPorId: r.criadoPorId, pendente: r._pendente };
  const ch = d.candidatos.map(c => c.foto && c.foto.chave || c.foto).filter(x => typeof x === 'string' && x);
  let m = {}; if (ch.length) { busy(true, 'Abrindo processo…'); try { m = await obterMidias(ch); } finally { busy(false); } }
  d.candidatos.forEach(c => { const k = typeof c.foto === 'string' ? c.foto : c.foto && c.foto.chave; c.foto = k ? { chave: k, src: m[k] || null } : null; });
  return d;
}
async function cipaProc(id, etapa) {
  VIEW = null;
  PROC = id ? await carregaProc(id) : procBlank(); PROC.mandatoFim = comMandato(PROC, S.empresaId).mandatoFim;
  // quem constitui a comissão eleitoral é o presidente e o vice da CIPA em exercício: sugere os da gestão anterior lançada no portal
  if (!PROC.primeira && !PROC.resultado && !PROC.comEl.pres && !PROC.comEl.vice) { const g = cipaRegs('processo').filter(x => x.id !== PROC.id && x.dados.resultado && (x.dados.posse || {}).data).sort((a, b) => b.dados.posse.data.localeCompare(a.dados.posse.data))[0]; if (g) { PROC.comEl.pres = g.dados.posse.presidente || ''; PROC.comEl.vice = g.dados.posse.vice || ''; } else cipistasDe(S.empresaId).l.filter(x => x.lista).forEach(x => { if (x.cargo === 'Presidente') PROC.comEl.pres = x.nome; if (x.cargo === 'Vice-presidente') PROC.comEl.vice = x.nome; }); }
  if (!id) preencheDatas(PROC);
  CIPA_ETAPA = etapa != null ? etapa : null;
  SUJO = false; renderProc();
}
const podeProc = () => !PROC.id || podeEditar({ criadoPor: (PROC._reg || {}).criadoPor, criadoPorId: (PROC._reg || {}).criadoPorId });
async function salvaProc(silencioso) {
  const d = PROC;
  if (d.primeira) { if (!dataOk(d.inicio)) return toast('Informe o início do processo.'), false; d.gestao = gestaoDe(dataOk(d.posse.data) ? d.posse.data : d.inicio); }
  if (!d.gestao) return toast('Informe a gestão (ex.: 2026/2027).'), false;
  const novo = !d.id; d.id = d.id || uid();
  busy(true, 'Salvando…');
  try {
    for (const c of d.candidatos) if (c.foto && !c.foto.chave && c.foto.src) c.foto.chave = await guardarMidia(c.foto.src.split(',')[1], 'image/jpeg', d.id);
    const dados = JSON.parse(JSON.stringify(d, (k, v) => k === '_reg' ? undefined : v));
    delete dados.id; delete dados.urnasAbertas;
    dados.candidatos = d.candidatos.map(c => Object.assign({}, c, { foto: c.foto && c.foto.chave || '' }));
    dados.tipo = 'processo';
    await salvarRegistro('cipa', novo ? d.id : d.id, d.edital.eleicaoData || hoje(), dados);
    if (navigator.onLine) { busy(true, 'Enviando ao servidor…'); await esperarSync(); busy(false); }
  } finally { busy(false); }
  const s = S.registros.find(x => x.id === d.id);
  if (s) d._reg = { criadoPor: s.criadoPor, criadoPorId: s.criadoPorId, pendente: s._pendente };
  SUJO = false; if (!silencioso) toast(navigator.onLine ? 'Processo salvo' : 'Salvo no aparelho. Será enviado quando houver internet.', 3500);
  return true;
}

/* ---------- tela do processo (9 etapas) ---------- */
const inp = (p, label, cls = 'c4', type = 'text', extra = '') => `<div class="f ${cls}"><label>${label}</label><input type="${type}" data-p="${p}" value="${esc(getPath(PROC, p))}" ${extra}>${type === 'date' && ehPrev(PROC, p) ? DICA_PREV : ''}</div>`;
const DICA_PREV = '<span class="hint prev">Data prevista. Pode alterar.</span>';
const txa = (p, label, cls = 'c12', rows = 3) => `<div class="f ${cls}"><label>${label}</label><textarea data-p="${p}" rows="${rows}">${esc(getPath(PROC, p))}</textarea></div>`;
function renderProc() {
  const d = PROC, pode = podeProc(), reus = d.id ? reunioesDe(d.id) : [], urnas = d.id ? urnasDe(d.id) : [];
  d.urnasAbertas = urnas.some(u => u.dados.status !== 'encerrada'); sugereMesa(d);
  const et = etapasCipa(d, reus);
  if (CIPA_ETAPA == null) { const i = et.findIndex(x => x !== 'ok'); CIPA_ETAPA = i < 0 ? 8 : i; }
  const sec = (i, corpo) => `<details class="sec cet" data-et="${i}" ${CIPA_ETAPA === i ? 'open' : ''}><summary><span class="cnum ${et[i]}">${et[i] === 'ok' ? '✓' : i + 1}</span><b>${ETAPAS_CIPA[i]}</b><span class="tag ${TAG_ET[et[i]][0]}">${TAG_ET[et[i]][1]}</span></summary><div class="in">${corpo}</div></details>`;
  $('#view').innerHTML = `<div id="cpF"><div class="ttl"><button id="cBack0"><em class="i i-volta"></em> Voltar</button><h2>${esc(titG(d))}</h2>${d.id ? '' : '<span class="hint">novo processo</span>'}</div>
   <p class="hint" style="margin-top:-6px">${esc(nomeEmp(empresa(S.empresaId)))}</p>
   <div class="cstep">${et.map((x, i) => `<button type="button" data-go="${i}" class="${x} ${CIPA_ETAPA === i ? 'cur' : ''}" title="${ETAPAS_CIPA[i]}"><i>${x === 'ok' ? '✓' : i + 1}</i><span>${ETAPAS_CIPA[i].split(' (')[0]}</span></button>`).join('')}</div>
   ${sec(0, etapa1())}${sec(1, etapa2())}${sec(2, etapa3())}${sec(3, etapa4(urnas))}${sec(4, etapa5())}${sec(5, etapa6())}${sec(6, etapa7())}${sec(7, etapa8())}${sec(8, etapa9(reus))}
   <div class="formbar">${d.id && perm().excluir ? '<button class="dan" id="cDel">Excluir</button>' : ''}<div style="flex:1"></div><button id="cBack">Voltar</button>${pode ? '<button class="pri" id="cSave">Salvar</button>' : ''}</div></div>`;
  ligaProc(pode, urnas, reus);
  window.scrollTo(0, 0);
}

function etapa1() {
  const d = PROC, p = prazosCipa(d), dim = dimCipa(d.empregados, d.grau), vc = d.primeira || d.resultado ? '' : vencCipa(S.empresaId);
  const origem = !vc ? (d.primeira || d.resultado || d.mandatoFim ? '' : 'A CIPA desta empresa não tem vencimento no Controle de validades. Informe a data aqui.') : d.mandatoFim === vc ? 'Término do mandato conforme o Controle de validades.' : `No Controle de validades, a CIPA vence em ${fmtD(vc)}. <button type="button" class="sm" id="cUsaVal">Usar esta data</button>`;
  return `${d.primeira ? inp('inicio', 'Início do processo *', 'c4', 'date') : inp('gestao', 'Gestão', 'c4', 'text', 'placeholder="2026/2027"') + inp('mandatoFim', 'Término do mandato em curso', 'c4', 'date')}
   <div class="f c4"><label>&nbsp;</label><div class="opts"><label><input type="checkbox" data-ck="primeira" ${d.primeira ? 'checked' : ''}>Primeira CIPA da empresa</label></div></div>
   <div class="c12 hint" id="cOr" style="margin-top:-6px" ${origem ? '' : 'hidden'}>${origem}</div>
   ${inp('empregados', 'Nº de empregados no estabelecimento', 'c4', 'number', 'min="0"')}
   <div class="f c4"><label>Grau de risco</label><select data-p="grau"><option value="">—</option>${[1, 2, 3, 4].map(g => `<option ${String(d.grau) === String(g) ? 'selected' : ''}>${g}</option>`).join('')}</select></div>
   <div class="c12 cdim">${d.empregados && d.grau ? `<b>Quadro I da NR-5:</b> ${dim.ef ? `${dim.ef} efetivo(s) e ${dim.su} suplente(s) para os representantes dos empregados (o empregador indica o mesmo número).` : 'nesta faixa o Quadro I não exige CIPA.'}
` : 'Informe o nº de empregados e o grau de risco para calcular o dimensionamento.'}</div>
   ${inp('efetivos', 'Efetivos (empregados)', 'c4', 'number', 'min="0"')}${inp('suplentes', 'Suplentes (empregados)', 'c4', 'number', 'min="0"')}
   <div class="f c4"><label>&nbsp;</label><div class="opts"><label><input type="checkbox" data-ck="dimOk" ${d.dimOk ? 'checked' : ''}>Dimensionamento confirmado</label></div></div>
   ${d.empregados && d.grau && dim.ef && (+d.efetivos !== dim.ef || +d.suplentes !== dim.su) ? `<div class="c12"><button type="button" class="sm" id="cUsaDim">Usar o cálculo: ${dim.ef} efetivo(s) e ${dim.su} suplente(s)</button></div>` : ''}
   <div class="c12"><label class="lbl">Comissão eleitoral</label><div id="cCom"></div></div>
   <div class="c12" id="cPz">${d.primeira ? (p ? `<div class="c12"><label class="lbl">Cronograma da primeira CIPA (a partir do início do processo)</label><table class="list cpz"><tbody>
     <tr><td>Início do processo, com a comissão eleitoral</td><td><b>${fmtD(d.inicio)}</b></td></tr>
     <tr><td>Comunicação do início do processo ao sindicato</td><td>com antecedência</td></tr>
     <tr><td>Publicação do edital</td><td>até <b>${fmtD(p.edital)}</b></td></tr>
     <tr><td>Período de inscrição</td><td>mínimo de <b>15 dias corridos</b></td></tr>
     <tr><td>Eleição</td><td>até <b>${fmtD(p.eleicao)}</b></td></tr>
     <tr><td>Posse</td><td>até <b>${fmtD(p.posse)}</b></td></tr>
     <tr><td>Treinamento</td><td>até 30 dias após a posse</td></tr></tbody></table><div class="hint">Sem mandato anterior, a NR-5 não fixa as datas do edital, da eleição e da posse. O portal prevê ${PRI.edital}, ${PRI.eleicao} e ${PRI.posse} dias a partir do início.</div></div>` : '<div class="c12 hint">Informe o início do processo para o portal montar o cronograma da primeira CIPA.</div>') : p ? `<div class="c12"><label class="lbl">Prazos da NR-5 (a partir do término do mandato)</label><table class="list cpz"><tbody>
     <tr><td>Convocação da eleição, com a publicação do edital</td><td>até <b>${fmtD(p.edital)}</b></td></tr>
     <tr><td>Comissão eleitoral</td><td>antes do edital <span class="hint">(a norma não fixa prazo)</span></td></tr>
     <tr><td>Comunicação do início do processo ao sindicato</td><td>com antecedência</td></tr>
     <tr><td>Período de inscrição</td><td>mínimo de <b>15 dias corridos</b></td></tr>
     <tr><td>Eleição</td><td>até <b>${fmtD(p.eleicao)}</b></td></tr>
     <tr><td>Posse da nova gestão</td><td><b>${fmtD(p.posse)}</b> <span class="hint">(primeiro dia útil após o término)</span></td></tr></tbody></table></div>` : ''}
   ${p ? '<div class="c12 cbtns" style="align-items:center"><button type="button" class="sm" id="cPrev">Preencher datas em branco</button><span class="hint">O portal preenche as datas das próximas etapas com este cronograma. Todas podem ser alteradas.</span></div>' : ''}</div>
   <div class="c12"><label class="lbl">Constituição da comissão eleitoral</label><div class="hint">Assina ${d.primeira ? 'o representante da empresa, que ainda não tem CIPA (NR-5, 5.5.2.1)' : 'o presidente e o vice da CIPA em exercício (NR-5, 5.5.2)'}. O documento sai com os nomes da comissão eleitoral preenchidos acima.</div></div>
   ${inp('comEl.data', 'Data do documento', 'c4', 'date')}${d.primeira ? inp('comEl.rep', 'Representante da empresa', 'c8') : inp('comEl.pres', 'Presidente da CIPA em exercício', 'c4') + inp('comEl.vice', 'Vice-presidente da CIPA em exercício', 'c4')}
   <div class="c12 cbtns"><button type="button" data-doc="comissao"><em class="i i-doc"></em> Constituição da comissão eleitoral (PDF)</button></div>`;
}
/* Confere cada data do processo com a NR-5. Devolve { campo: { t: aviso, sug: data sugerida } }.
   O aviso não impede salvar: a pessoa usa a data sugerida ou mantém a dela (fica registrado em d.aceites). */
const dataOk = x => /^20\d{2}-\d{2}-\d{2}$/.test(x || '');
/* quando o treinamento cabe no cronograma: depois da eleição e antes da posse (na primeira CIPA, até 30 dias depois dela).
   Sugere os últimos dias úteis antes da posse, contando até 8 horas por dia; ini e fim ficam vazios quando não há mais tempo. */
function janelaTreino(d) {
  const uf = (empresa(S.empresaId) || {}).uf, p = !d.primeira && dataOk(d.mandatoFim) ? prazosCipa(d) : null, ed = d.edital || {}, po = d.posse || {};
  const elei = dataOk(ed.eleicaoData) ? ed.eleicaoData : '', posse = dataOk(po.data) ? po.data : !d.primeira && p ? p.posse : '';
  if (!elei && !posse) return null;
  const n = Math.max(1, Math.ceil((+(d.treino || {}).carga || CARGA_CIPA[d.grau] || 8) / 8)), prox = x => diaUtil(addDias(x, 1), uf), ant = x => { do x = addDias(x, -1); while (diaUtil(x, uf) !== x); return x; };
  const min = elei ? prox(elei) : '', max = !posse ? '' : d.primeira ? addDias(posse, 30) : ant(posse), piso = [min, diaUtil(hoje(), uf)].sort().pop();
  const o = { elei, posse, min, max, ini: '', fim: '' };
  if (posse) { let fim = ant(posse), ini = fim; for (let i = 1; i < n; i++) ini = ant(ini); if (ini >= piso) { o.ini = ini; o.fim = fim; return o; } }
  let ini = piso, fim = ini; for (let i = 1; i < n; i++) fim = prox(fim);
  if (!max || fim <= max) { o.ini = ini; o.fim = fim; }
  return o;
}
function sinaisCipa(d) {
  const o = {}, h = hoje(), ed = d.edital || {}, po = d.posse || {}, tr = d.treino || {}, p = !d.primeira && dataOk(d.mandatoFim) ? prazosCipa(d) : null, uf = (empresa(S.empresaId) || {}).uf, f = fmtD;
  const poe = (k, v, t, sug) => { if (dataOk(v) && !o[k]) o[k] = { v, t, sug: dataOk(sug) && sug !== v ? sug : '' }; };
  const util = x => diaUtil(x, uf) === x, antes = x => { while (!util(x)) x = addDias(x, -1); return x; };
  if (p && !d.resultado && p.edital < h && !(dataOk(ed.data) && ed.data <= p.edital)) poe('mandatoFim', d.mandatoFim, `O prazo para convocar a eleição, de 60 dias antes do término, acabou em ${f(p.edital)}.`);
  if (p && ed.data > p.edital) poe('edital.data', ed.data, `O edital deveria sair até ${f(p.edital)}, 60 dias antes do fim do mandato (NR-5, 5.5.1).`, p.edital >= h ? p.edital : '');
  if (d.primeira && dataOk(d.inicio) && ed.data < d.inicio) poe('edital.data', ed.data, `O edital está antes do início do processo, em ${f(d.inicio)}.`, d.inicio);
  if (dataOk(ed.sindicato) && dataOk(ed.data) && ed.sindicato > ed.data) poe('edital.sindicato', ed.sindicato, `O sindicato deve ser comunicado com antecedência; o edital é de ${f(ed.data)} (NR-5, 5.5.1.1).`);
  if (dataOk(ed.data) && ed.inscIni < ed.data) poe('edital.inscIni', ed.inscIni, `As inscrições começam antes do edital, que é de ${f(ed.data)}.`, ed.data);
  if (dataOk(ed.inscIni)) {
    const min = addDias(ed.inscIni, 14);
    if (ed.inscFim < ed.inscIni) poe('edital.inscFim', ed.inscFim, 'O término das inscrições está antes do início.', min);
    else if (ed.inscFim < min) poe('edital.inscFim', ed.inscFim, `As inscrições ficam abertas por ${difDias(ed.inscIni, ed.inscFim) + 1} dia(s); o mínimo é de 15 dias corridos, até ${f(min)} (NR-5, 5.5.3, “b”).`, min);
  }
  const lim = p ? antes(p.eleicao) : '', fi = dataOk(ed.inscFim) ? ed.inscFim : '';
  if (fi && ed.eleicaoData <= fi) poe('edital.eleicaoData', ed.eleicaoData, `A eleição precisa ser depois do fim das inscrições, em ${f(fi)}.`, diaUtil(addDias(fi, 1), uf));
  if (p && ed.eleicaoData > p.eleicao) poe('edital.eleicaoData', ed.eleicaoData, `A eleição deve ser até ${f(p.eleicao)}, 30 dias antes do fim do mandato (NR-5, 5.5.3, “f”).`, lim >= h && lim > fi ? lim : '');
  if (dataOk(ed.eleicaoData) && !util(ed.eleicaoData)) poe('edital.eleicaoData', ed.eleicaoData, 'A eleição deve ser em dia normal de trabalho, e esta data cai em fim de semana ou feriado (NR-5, 5.5.3, “g”).', antes(ed.eleicaoData) > fi ? antes(ed.eleicaoData) : diaUtil(ed.eleicaoData, uf));
  (d.candidatos || []).forEach((c, n) => {
    if (dataOk(ed.inscIni) && c.inscricao < ed.inscIni) poe('cand.' + n, c.inscricao, `Inscrição antes da abertura, em ${f(ed.inscIni)}.`);
    if (fi && c.inscricao > fi) poe('cand.' + n, c.inscricao, `Inscrição depois do encerramento, em ${f(fi)}.`);
  });
  if (p && !d.primeira && dataOk(po.data) && po.data !== p.posse) poe('posse.data', po.data, `A posse deve ser no primeiro dia útil após o término do mandato: ${f(p.posse)} (NR-5, 5.4.7).`, p.posse);
  const jt = janelaTreino(d), qp = jt && (dataOk(po.data) ? 'em' : 'prevista para');
  if (jt) ['ini', 'fim'].forEach(k => { const v = tr[k];
    if (jt.elei && v <= jt.elei) poe('treino.' + k, v, `O treinamento deve ser depois da eleição, que é em ${f(jt.elei)}, porque os eleitos participam.`, jt[k]);
    if (jt.posse && !d.primeira && v >= jt.posse) poe('treino.' + k, v, `O treinamento deve terminar antes da posse, ${qp} ${f(jt.posse)} (NR-5, 5.7.1).`, jt[k]);
    if (jt.posse && d.primeira && v > jt.max) poe('treino.' + k, v, `Na primeira CIPA, o treinamento vai até 30 dias após a posse: ${f(jt.max)} (NR-5, 5.7.1.1).`, jt[k]);
  });
  if (dataOk(tr.ini) && tr.fim < tr.ini) poe('treino.fim', tr.fim, 'O término do treinamento está antes do início.', tr.ini);
  return o;
}
const ETAPA_SINAL = k => k === 'mandatoFim' ? 0 : k.startsWith('edital') ? 1 : k.startsWith('cand') ? 2 : k.startsWith('posse') ? 6 : 5;
/* ---------- preenchimento automático das datas ----------
   Calcula as datas previstas a partir do término do mandato (ou do início, na primeira CIPA) e guarda em d.auto o que foi preenchido.
   Enquanto a data for a prevista, ela acompanha o cronograma. A que a pessoa digitou (ou apagou, d.auto[k] = '') não muda.
   Com candidato inscrito, urna aberta ou eleição apurada, as datas do edital não andam mais; só o que está em branco é preenchido.
   A comunicação ao sindicato e a assinatura são fatos, não previsão: ficam para a pessoa. */
function preencheDatas(d, tudo) {
  const p = prazosCipa(d), h = hoje(), uf = (empresa(S.empresaId) || {}).uf, ed = d.edital, mud = [], a = d.auto = d.auto || {}; if (!p || !(d.primeira ? dataOk(d.inicio) : dataOk(d.mandatoFim))) return mud;
  const util = x => diaUtil(x, uf), antes = x => { while (util(x) !== x) x = addDias(x, -1); return x; }, max = (x, y) => x > y ? x : y;
  const preso = d.resultado || (d.candidatos || []).length || d.urnasAbertas;
  const poe = (k, v) => { const at = getPath(d, k); if (!dataOk(v) || (at ? a[k] !== at || (preso && /^(edital|comEl)/.test(k)) : a[k] === '' && !tudo)) return; a[k] = v; if (v !== at) { setPath(d, k, v); mud.push(k); } };
  if (d.primeira) poe('comEl.data', d.inicio);
  if (!d.resultado) {
    const lim = d.primeira ? max(antes(p.edital), util(d.inicio)) : antes(p.edital);
    poe('edital.data', d.primeira || lim >= h ? lim : dataOk(ed.data) && ed.data <= h ? ed.data : h);   // prazo já vencido: o quanto antes
    if (dataOk(ed.data)) poe('edital.inscIni', ed.data);
    if (dataOk(ed.inscIni)) poe('edital.inscFim', util(addDias(ed.inscIni, 14)));   // mínimo de 15 dias corridos (NR-5, 5.5.3, "b")
    if (dataOk(ed.inscFim)) poe('edital.eleicaoData', max(antes(p.eleicao), util(addDias(ed.inscFim, 1))));
  } else poe('posse.data', dataOk(ed.eleicaoData) ? max(p.posse, util(addDias(ed.eleicaoData, 1))) : p.posse);
  if (!d.treino.concluidoEm && !Object.values(d.treino.presentes || {}).some(Boolean)) { const j = janelaTreino(d); if (j && j.elei && j.posse && j.ini) { poe('treino.ini', j.ini); poe('treino.fim', j.fim); } }
  return mud;
}
const ehPrev = (d, k) => { const v = getPath(d, k); return !!v && (d.auto || {})[k] === v; };
/* o edital está feito quando alguém pôs o local da votação ou mexeu nas datas: data só prevista não conclui a etapa */
const editalOk = d => { const ed = d.edital || {}; return !!(ed.eleicaoData && ed.inscIni && ed.inscFim) && (!ehPrev(d, 'edital.eleicaoData') || !!d.resultado || (d.candidatos || []).length > 0 || (ed.locais || []).some(l => l.local)); };
const aceito = (d, k, x) => { const a = (d.aceites || {})[k]; return a && a.v === x.v && a.t === x.t ? a : null; };
const sinaisAbertos = d => { const s = sinaisCipa(d); return Object.keys(s).filter(k => !aceito(d, k, s[k])); };
/* período do treinamento pelo cronograma, com botão para usar a sugestão */
function dicaTreino(pode, refaz) {
  const d = PROC, box = $('#cTrH'); if (!box) return;
  const j = janelaTreino(d), tr = d.treino, f = fmtD;
  if (!j || !j.posse) { box.innerHTML = d.primeira ? 'Informe a data da posse, na etapa 7, para o portal conferir o prazo do treinamento.' : 'Informe o término do mandato, na etapa 1, ou a data da posse, na etapa 7, para o portal conferir o prazo do treinamento.'; return; }
  box.innerHTML = `Pelo cronograma, o treinamento deve ser feito ${j.min && j.min <= j.max ? `de <b>${f(j.min)}</b> ` : ''}até <b>${f(j.max)}</b>. ` + (!j.ini ? 'Não há mais dias úteis suficientes dentro desse prazo.'
    : tr.ini === j.ini && tr.fim === j.fim ? '' : `Sugestão: ${j.ini === j.fim ? f(j.ini) : f(j.ini) + ' a ' + f(j.fim)}.${pode ? ' <button type="button" class="sm" id="cTrU">Usar estas datas</button>' : ''}`);
  if ($('#cTrU')) $('#cTrU').onclick = () => { tr.ini = j.ini; tr.fim = j.fim; SUJO = true; refaz(5); };
}
/* mostra os avisos embaixo de cada data, sem redesenhar a tela (roda a cada data digitada) */
function sinaliza(pode, refaz) {
  const d = PROC, s = sinaisCipa(d);
  dicaTreino(pode, refaz);
  $$('#cpF .sinal,#cpF .sinN').forEach(x => x.remove()); $$('#cpF .foraNR').forEach(x => x.classList.remove('foraNR'));
  const n = {};
  Object.keys(s).forEach(k => {
    const x = s[k], a = aceito(d, k, x), el = k.startsWith('cand.') ? $(`#cpF [data-c="${k.slice(5)}.inscricao"]`) : $(`#cpF [data-p="${k}"]`);
    if (!a) n[ETAPA_SINAL(k)] = (n[ETAPA_SINAL(k)] || 0) + 1;
    if (!el) return;
    const b = document.createElement('div'); b.className = 'sinal' + (a ? ' ok' : ''); b.setAttribute('role', 'status');
    b.innerHTML = a ? `${esc(x.t)} <b>Data mantida por ${esc(a.por)} em ${fmtD(a.em)}.</b>` : `<span>${esc(x.t)}</span>${pode ? `<div>${x.sug ? `<button type="button" class="sm" data-sug>Usar ${fmtD(x.sug)}</button>` : ''}<button type="button" class="sm" data-man>Manter ${fmtD(x.v)}</button></div>` : ''}`;
    if (!a) el.classList.add('foraNR'); el.insertAdjacentElement('afterend', b);
    const us = b.querySelector('[data-sug]'), ma = b.querySelector('[data-man]');
    if (us) us.onclick = () => { setPath(d, k, x.sug); SUJO = true; refaz(ETAPA_SINAL(k)); };
    if (ma) ma.onclick = () => { d.aceites = Object.assign({}, d.aceites, { [k]: { v: x.v, t: x.t, por: S.user.nome, em: hoje() } }); SUJO = true; sinaliza(pode, refaz); };
  });
  Object.keys(n).forEach(e => { const t = $(`#cpF details[data-et="${e}"]>summary b`); if (t) t.insertAdjacentHTML('afterend', `<span class="tag s-ab sinN">${n[e]} data${n[e] > 1 ? 's' : ''} a rever</span>`); });
}
function etapa2() {
  const ed = PROC.edital, av = ed.sindicato ? [] : ['Comunique ao sindicato da categoria o início do processo eleitoral e registre a data. Pode ser por meio eletrônico, com confirmação de entrega (NR-5, 5.5.1.1).'];
  return `${inp('edital.cidade', 'Cidade', 'c4')}${inp('edital.data', 'Data do edital', 'c4', 'date')}${inp('edital.eleicaoData', 'Data da eleição', 'c4', 'date')}
   ${inp('edital.inscIni', 'Inscrições – início', 'c4', 'date')}${inp('edital.inscFim', 'Inscrições – término', 'c4', 'date')}${inp('edital.inscLocal', 'Onde se inscrever', 'c4')}
   <div class="c12"><label class="lbl">Locais e horários de votação</label><div id="cLoc"></div></div>
   ${inp('edital.assNome', 'Assinado por', 'c4')}${inp('edital.assCargo', 'Cargo', 'c4')}${inp('edital.sindicato', 'Sindicato comunicado em', 'c4', 'date')}
   ${av.length ? `<div class="c12">${av.map(a => `<div class="al a" style="cursor:default"><em class="i i-alerta"></em> <span>${esc(a)}</span></div>`).join('')}</div>` : ''}
   <div class="c12 cbtns"><button type="button" data-doc="edital"><em class="i i-doc"></em> Edital de convocação (PDF)</button></div>`;
}
function etapa3() {
  const cs = PROC.candidatos;
  return `<div class="c12 cbtns" style="align-items:center"><button type="button" data-doc="ficha"><em class="i i-print"></em> Ficha de inscrição para imprimir (PDF)</button><span class="hint">A empresa imprime, o candidato preenche e fica com o comprovante.</span></div>
   <div class="c12 hint">Cada candidato aparece na urna com a foto. A data de admissão é usada para desempate (fica quem tem mais tempo de casa).</div>
   <div class="c12" id="cCand">${cs.map((c, i) => `<div class="ccand">
     <label class="cfoto">${c.foto && c.foto.src ? `<img src="${c.foto.src}" alt="">` : '<span><em class="i i-camera"></em><br>Foto</span>'}<input type="file" accept="image/*" data-foto="${i}" hidden></label>
     <div class="in" style="flex:1;padding:0">
      <div class="f c6"><label>Nome *</label><input data-c="${i}.nome" value="${esc(c.nome)}"></div>
      <div class="f c6"><label>Nome na urna (opcional)</label><input data-c="${i}.apelido" value="${esc(c.apelido)}" placeholder="Como é conhecido"></div>
      <div class="f c4"><label>Função</label><input data-c="${i}.funcao" value="${esc(c.funcao)}"></div>
      <div class="f c4"><label>Setor</label><input data-c="${i}.setor" value="${esc(c.setor)}"></div>
      <div class="f c4"><label>Admissão</label><input type="date" data-c="${i}.admissao" value="${esc(c.admissao)}"></div>
      <div class="f c4"><label>Data da inscrição</label><input type="date" data-c="${i}.inscricao" value="${esc(c.inscricao)}"></div>
     </div><button type="button" class="sm dan" data-rmc="${i}" title="Remover candidato">✕</button></div>`).join('') || '<p class="hint">Nenhum candidato inscrito.</p>'}</div>
   <div class="c12 cbtns"><button type="button" id="cAddC">+ Inscrever candidato</button>
    <button type="button" data-doc="inscritos" ${cs.length ? '' : 'disabled'}><em class="i i-doc"></em> Relação de inscritos (PDF)</button>
    <button type="button" data-doc="cartaz" ${cs.length ? '' : 'disabled'}><em class="i i-imagem"></em> Cartaz dos candidatos (PDF)</button></div>`;
}
function totaisUrnas(urnas) {
  const v = { branco: 0 }, votantes = []; let n = 0;
  urnas.forEach(u => { Object.entries(u.dados.votos || {}).forEach(([k, n]) => v[k] = (v[k] || 0) + n); (u.dados.votantes || []).forEach(x => votantes.push(x)); n += nUrna(u.dados); });
  return { votos: v, votantes, n };
}
/* quantos votaram na urna. Até a 0.20.33 a urna guardava os nomes; agora guarda só a quantidade (os nomes ficam na lista assinada em papel) */
const nUrna = u => u.qtd != null ? +u.qtd : (u.votantes || []).length;
/* mesa da eleição: vem sugerida com a comissão eleitoral (quem tem função de presidente/secretário; senão, o 1º e o 2º nomes).
   Acompanha a comissão enquanto ninguém trocar o nome sugerido. */
function sugereMesa(d) {
  completaEleitos(d); const el = d.eleicao; if (d.resultado || !el) return;
  const l = (d.comissao || []).filter(c => String(c.nome || '').trim()), f = c => norm(String(c.funcao || ''));
  const pres = l.find(c => /president/.test(f(c)) && !/vice/.test(f(c))) || l.find(c => !/secret/.test(f(c))) || l[0], sec = l.find(c => c !== pres && /secret/.test(f(c))) || l.find(c => c !== pres);
  const sug = el.sug || {}, novo = { mesaPres: pres ? pres.nome.trim() : '', mesaSec: sec ? sec.nome.trim() : '' };
  Object.keys(novo).forEach(k => { if (!el[k] || el[k] === sug[k]) el[k] = novo[k]; });
  el.sug = novo;
}
/* empresa usada nas simulações: mostra as mesmas mensagens das outras, mas deixa continuar */
const ehTeste = id => { const e = empresa(id || S.empresaId) || {}; return [e.fantasia, e.razao].some(x => /^empresa teste\b/.test(norm(String(x || '')).trim())); };
/* na empresa de simulação, mostra a mensagem e pergunta se continua; nas outras, só mostra e não deixa */
async function barra(msg) { if (!msg) return false; if (!ehTeste()) { toast(msg, 6000); return true; } return !(await confirma(msg + ' Numa empresa de verdade, a votação ficaria bloqueada aqui. Continuar a simulação?', 'Continuar simulação')); }
/* motivo para não votar agora ('' = liberado). A votação só acontece depois das inscrições e no dia do edital; se foi prorrogada, a partir do dia seguinte.
   Urna aberta no dia certo segue até o dia seguinte, por causa do turno da noite. */
function travaVoto(d, urna) {
  const ed = d.edital || {}, h = hoje(), el = ed.eleicaoData;
  if (!dataOk(ed.inscFim) || !dataOk(el)) return 'Preencha no edital o término das inscrições e a data da eleição.';
  if (h <= ed.inscFim) return `As inscrições vão até ${fmtD(ed.inscFim)}. A votação só abre depois disso, no dia da eleição (${fmtD(el)}).`;
  if (h < el) return `A eleição é em ${fmtD(el)}. A urna só abre nesse dia.`;
  if ((d.eleicao || {}).prorrogada) return h > el ? '' : `A votação foi prorrogada: a urna abre a partir de ${fmtD(addDias(el, 1))}.`;
  if (h > el && !(urna && urna.aberta && diaLocal(urna.aberta) === el && h === addDias(el, 1))) return `A eleição foi em ${fmtD(el)}. Se a data mudou, corrija no edital.`;
  return '';
}
function etapa4(urnas) {
  const d = PROC, el = d.eleicao, tv = totaisUrnas(urnas), emp = +d.empregados || 0, pct = emp ? tv.n / emp * 100 : 0;
  const minhaId = localStorage.getItem('urna:' + d.id);
  const minha = urnas.find(u => u.id === minhaId && u.dados.status !== 'encerrada');
  const trava = d.resultado ? '' : travaVoto(d, minha && minha.dados);
  const todasEnc = urnas.length && urnas.every(u => u.dados.status === 'encerrada');
  return `${inp('empregados', 'Efetivo de empregados (quórum)', 'c4', 'number')}${inp('eleicao.mesaPres', 'Presidente da mesa', 'c4', 'text', 'list="lsMesa" autocomplete="off"')}${inp('eleicao.mesaSec', 'Secretária(o) da mesa', 'c4', 'text', 'list="lsMesa" autocomplete="off"')}
   <datalist id="lsMesa">${d.comissao.filter(c => c.nome).map(c => `<option value="${esc(c.nome)}">`).join('')}</datalist>
   ${d.resultado ? '' : `<div class="c12 hint" style="margin-top:-6px">${d.comissao.some(c => c.nome) ? 'Sugestão com os nomes da comissão eleitoral. Se for outra pessoa, é só trocar.' : 'Preencha a comissão eleitoral na etapa 1 para os nomes virem sugeridos aqui.'}</div>`}
   <div class="c12 curnas">
    <div class="cpart"><div><b>${tv.n}</b> de ${emp || '—'} empregados votaram${emp ? ` · <b>${pct.toFixed(1).replace('.', ',')}%</b>` : ''}</div>
     <div class="qbar"><i style="width:${Math.min(100, pct)}%;background:${pct >= 50 ? 'var(--g)' : '#e0a100'}"></i></div>
     <span class="hint">Quórum: 50% dos empregados${el.prorrogada ? ' (votação prorrogada: válida com no mínimo 1/3)' : ''}. Os votos só são somados na apuração.</span></div>
    ${urnas.length ? `<table class="list"><thead><tr><th>Urna</th><th>Aberta por</th><th>Votos</th><th>Situação</th></tr></thead><tbody>${urnas.map(u => `<tr><td>${esc(u.dados.nome || 'Urna')}</td><td>${esc(nomeUsr(u.criadoPorId) || u.criadoPor)}</td><td>${nUrna(u.dados)}</td><td><span class="tag ${u.dados.status === 'encerrada' ? 's-ok' : 's-pe'}">${u.dados.status === 'encerrada' ? 'Encerrada' : 'Recebendo votos'}</span></td></tr>`).join('')}</tbody></table>` : ''}
   </div>
   ${trava ? `<div class="c12"><div class="al a" style="cursor:default"><em class="i i-alerta"></em> <span><b>Votação bloqueada.</b> ${esc(trava)}</span></div>${ehTeste() ? '<p class="hint" style="margin:6px 0 0">Empresa de simulação: você pode continuar mesmo assim.</p>' : ''}</div>` : ''}
   ${d.resultado ? '<div class="c12 hint">Votação encerrada e apurada.</div>' : `<div class="c12 cbtns">
    ${!d.id || !d.candidatos.length ? '<span class="hint">Salve o processo com os candidatos para abrir a urna.</span>' : minha ? `<button type="button" class="pri" id="cUrna" data-u="${esc(minha.id)}"><em class="i i-urna"></em> Continuar a urna deste aparelho</button>` : `<button type="button" class="pri" id="cUrna" ${trava && !ehTeste() ? 'disabled' : ''}><em class="i i-urna"></em> Abrir urna neste aparelho</button>`}
    ${urnas.length ? `<button type="button" id="cApurar" ${todasEnc ? '' : 'title="Encerre todas as urnas antes"'}><em class="i i-check"></em> Encerrar votação e apurar</button>` : ''}
    ${tv.votantes.length ? '<button type="button" data-doc="votantes"><em class="i i-doc"></em> Lista de votação (PDF)</button>' : ''}</div>
    <div class="c12 hint">Cada empregado assina a lista de votação em papel, emitida pela empresa, antes de votar. A urna não registra nomes, só a quantidade de votos.</div>`}`;
}
/* horário da apuração: começa quando a última urna foi encerrada e termina quando o portal fechou a contagem */
function horasApuracao(d) {
  const r = d.resultado; if (!r || !r.em) return; const el = d.eleicao, hm = iso => new Date(iso).toTimeString().slice(0, 5);
  const u = urnasDe(d.id).map(x => x.dados.encerrada).filter(x => x && x <= r.em).sort().pop();
  if (!el.hFim) el.hFim = hm(r.em);
  if (!el.hIni) el.hIni = u && diaLocal(u) === diaLocal(r.em) ? hm(u) : hm(r.em);
}
function etapa5() {
  const d = PROC, r = d.resultado; horasApuracao(d);
  if (!r) return '<div class="c12 hint">A apuração é feita automaticamente quando a votação é encerrada.</div>';
  const max = Math.max(1, ...r.votos.map(x => x.votos)), pz = prazoEstab(d);
  const papel = id => r.efetivos.includes(id) ? `${r.efetivos.indexOf(id) + 1}º Efetivo` : r.suplentes.includes(id) ? `${r.suplentes.indexOf(id) + 1}º Suplente` : 'Não eleito';
  return `<div class="c12"><div class="cres"><div><b>${r.total}</b><span>votos apurados</span></div><div><b>${r.brancos}</b><span>em branco</span></div><div><b>${(r.pct || 0).toFixed(1).replace('.', ',')}%</b><span>participação (${r.votantes} de ${r.empregados})</span></div></div>
    ${r.votos.map(x => `<div class="cvoto"><div><b>${esc(nomeCand(d, x.id))}</b><span class="tag ${r.efetivos.includes(x.id) ? 's-ok' : r.suplentes.includes(x.id) ? 's-pe' : 's-na'}">${papel(x.id)}</span>${r.efetivos.includes(x.id) || r.suplentes.includes(x.id) ? `<span class="tag s-ab"><em class="i i-escudo" style="width:14px;height:14px;vertical-align:-2px;color:inherit"></em> Garantia de emprego${pz ? ' até ' + fmtD(pz.ate) : ''}</span>` : ''}<em>${x.votos} voto(s)</em></div><p><i style="width:${x.votos / max * 100}%"></i></p></div>`).join('')}
    <p class="hint">Apurado em ${new Date(r.em).toLocaleString('pt-BR')}${pz ? '' : ' · a data final da garantia de emprego aparece depois de informar a posse'}${r.empates ? ' · empate decidido pelo maior tempo de serviço' : ''}.</p></div>
   ${inp('eleicao.presentes', 'Presentes na apuração (para a ata)', 'c12', 'text', 'placeholder="Ex.: Patrícia da Silva Félix, Manoela Conceição (representante da Romseg)"')}
   ${inp('eleicao.hIni', 'Hora de início da apuração', 'c4', 'time')}${inp('eleicao.hFim', 'Hora de encerramento', 'c4', 'time')}<div class="f c4"><label>&nbsp;</label><span class="hint">Horários registrados automaticamente na apuração.</span></div>${txa('eleicao.ocorrencias', 'Ocorrências durante a votação (se houver)', 'c12', 2)}
   <div class="c12 cbtns"><button type="button" data-doc="ataEleicao"><em class="i i-doc"></em> Ata de eleição (PDF)</button>${totaisUrnas(urnasDe(d.id)).votantes.length ? '<button type="button" data-doc="votantes"><em class="i i-doc"></em> Lista de votação (PDF)</button>' : ''}${isAdm() ? '<button type="button" class="dan" id="cReap">Desfazer apuração</button>' : ''}</div>`;
}
/* presidente e vice da CIPA: as opções acompanham, na hora, os indicados pelo empregador e os titulares eleitos */
function atualizaPosse() {
  const d = PROC, po = d.posse, r = d.resultado, box = $('#cEmpr'); if (!box || !r) return;
  const ef = +d.efetivos || 0, su = +d.suplentes || 0, emp = (po.empregador || []).filter(x => String(x.nome || '').trim()), qEf = emp.filter(x => x.tipo === 'Efetivo').length, qSu = emp.filter(x => x.tipo === 'Suplente').length;
  $('#cEmprH').innerHTML = qEf !== ef || qSu !== su ? `<em class="i i-alerta"></em> O empregador deve indicar ${ef} efetivo(s) e ${su} suplente(s); hoje há ${qEf} e ${qSu}.` : '';
  const poe = (k, l, vazio) => { const sel = $(`#cpF [data-p="posse.${k}"]`); if (l.length === 1 && !po[k] && k === 'vice') po[k] = l[0]; if (po[k] && !l.includes(po[k])) po[k] = '';
    sel.innerHTML = `<option value="">${l.length ? 'Escolha…' : '—'}</option>` + l.map(n => `<option ${po[k] === n ? 'selected' : ''}>${esc(n)}</option>`).join(''); $('#h-' + k).textContent = l.length ? '' : vazio; };
  $('#cEmprL').innerHTML = emp.length ? ['Efetivo', 'Suplente'].map(t => emp.filter(x => x.tipo === t).map((x, i) => `${i + 1}º ${t}: <b>${esc(x.nome)}</b>`).join(' · ')).filter(Boolean).join(' · ') : 'Ninguém indicado ainda. Preencha na etapa 6, em Treinamento.';
  $('#cTpL').innerHTML = membrosCipa(d).map(m => `<label><input type="checkbox" data-tp="${esc(m.nome)}" ${d.treino.presentes[m.nome] ? 'checked' : ''}>${esc(m.nome)} <span class="hint">(${repMembro(m)})</span></label>`).join('') || '<span class="hint">Os membros aparecem aqui depois da apuração e da indicação do empregador.</span>';
  poe('presidente', emp.filter(x => x.tipo === 'Efetivo').map(x => x.nome), 'Digite na etapa 6, em Treinamento, o nome de quem o empregador indicou como Efetivo. Ele aparece aqui.');
  poe('vice', r.efetivos.map(id => nomeCand(d, id)).filter(Boolean), ef ? 'Nenhum titular eleito nesta apuração.' : 'Falta o número de efetivos e suplentes. Preencha na etapa 1, em Dados do processo, e os eleitos aparecem aqui.');
}
/* apuração feita sem o dimensionamento: quando ele é preenchido, define os eleitos pelos votos já contados */
function completaEleitos(d) {
  const r = d.resultado, ef = +d.efetivos || 0, su = +d.suplentes || 0;
  if (!r || !ef || r.efetivos.length || r.suplentes.length) return;
  const l = (r.votos || []).filter(x => x.votos > 0).map(x => x.id); if (!l.length) return;
  r.efetivos = l.slice(0, ef); r.suplentes = l.slice(ef, ef + su); SUJO = true;
}
function etapa7() {
  const d = PROC, po = d.posse, r = d.resultado, ef = +d.efetivos || 0, su = +d.suplentes || 0, pzE = prazoEstab(d), pz = prazosCipa(d);
  if (!r) return '<div class="c12 hint">Disponível depois da apuração.</div>';
  return `${inp('posse.data', 'Data da posse', 'c4', 'date')}${inp('posse.hora', 'Hora', 'c4', 'time')}${inp('posse.local', 'Local', 'c4')}
   ${pz && d.primeira ? `<div class="c12 hint" style="margin-top:-6px">Pelo cronograma da primeira CIPA, a posse está prevista até <b>${fmtD(pz.posse)}</b>.</div>` : pz ? `<div class="c12 hint" style="margin-top:-6px">Pela NR-5 (5.4.7), a posse é no primeiro dia útil após o término do mandato: <b>${fmtD(pz.posse)}</b>. Feriado municipal não entra nesta conta.</div>` : ''}
   ${inp('posse.repLegal', 'Representante legal da empresa (presidente da sessão)', 'c6')}${inp('posse.presentes', 'Presentes', 'c6')}
   <div class="c12"><label class="lbl">Representantes dos empregados (eleitos)</label><div class="hint">${r.efetivos.map((id, i) => `${i + 1}º Efetivo: <b>${esc(nomeCand(d, id))}</b>`).join(' · ')}${r.suplentes.length ? ' · ' + r.suplentes.map((id, i) => `${i + 1}º Suplente: <b>${esc(nomeCand(d, id))}</b>`).join(' · ') : ''}</div>
    <div class="cdim" style="margin-top:10px">${pzE ? `Mandato até <b>${fmtD(pzE.fim)}</b>. Os eleitos, efetivos e suplentes, têm <b>garantia de emprego até ${fmtD(pzE.ate)}</b>.` : 'Informe a data da posse para calcular até quando vai a garantia de emprego dos eleitos.'}</div></div>
   <div class="c12"><label class="lbl">Representantes do empregador (indicados)</label><div class="hint" id="cEmprL"></div></div>
   <div class="f c4"><label>Presidente (indicado pelo empregador)</label><select data-p="posse.presidente"></select><span class="hint" id="h-presidente"></span></div>
   <div class="f c4"><label>Vice-presidente (eleito entre os titulares dos empregados)</label><select data-p="posse.vice"></select><span class="hint" id="h-vice"></span></div>
   ${inp('posse.secretario', 'Secretária(o)', 'c4')}
   <div class="c12"><label class="lbl">Calendário anual de reuniões ordinárias</label>
    <div class="toolbar" style="margin:4px 0"><button type="button" class="sm" id="cCal">Gerar 12 reuniões mensais a partir da posse</button></div><div id="cCalL"></div></div>
   <div class="c12 cbtns"><button type="button" data-doc="ataPosse" ${po.data ? '' : 'disabled'}><em class="i i-doc"></em> Ata de posse (PDF)</button></div>`;
}
function freqCipa(d, reus) {
  const ms = membrosCipa(d), ord = reus.filter(r => r.dados.reuTipo !== 'Extraordinária' && r.dados.ata);
  return ms.map(m => { const f = ord.filter(r => (r.dados.presenca || {})[m.nome] === 'F').length; return Object.assign({}, m, { faltas: f, pres: ord.filter(r => (r.dados.presenca || {})[m.nome] === 'P').length }); });
}
/* comunicado à empresa sobre a estabilidade dos eleitos, emitido depois da posse */
function etapa8() {
  const d = PROC, r = d.resultado, pz = prazoEstab(d), em = d.estab || {};
  if (!r) return '<div class="c12 hint">Disponível depois da apuração.</div>';
  const l = r.efetivos.map((id, i) => [`${i + 1}º Efetivo`, id]).concat(r.suplentes.map((id, i) => [`${i + 1}º Suplente`, id]));
  return `<div class="c12"><label class="lbl">Empregados eleitos com garantia de emprego</label><div class="hint">${l.map(([c, id]) => `${c}: <b>${esc(nomeCand(d, id))}</b>`).join(' · ')}</div>
    <div class="cdim" style="margin-top:10px">${pz ? `Garantia de emprego até <b>${fmtD(pz.ate)}</b>, um ano depois do fim do mandato, em ${fmtD(pz.fim)}.` : 'Informe a data da posse, na etapa 7, para o comunicado sair com a data final da garantia de emprego.'}</div></div>
   <div class="c12 hint">Assinado por ${ASSINA_ESTAB}.${em.em ? ` Último comunicado gerado em <b>${fmtD(em.em)}</b>, por ${esc(em.por)}.` : ''}</div>
   <div class="c12 cbtns"><button type="button" data-doc="estabilidade"><em class="i i-escudo"></em> Comunicado de garantia de emprego (PDF)</button></div>`;
}
function etapa9(reus) {
  const d = PROC, cal = d.posse.calendario || [], h = hoje();
  if (!d.posse.data) return '<div class="c12 hint">Disponível depois da posse.</div>';
  const linhas = cal.map(c => ({ data: c.data, prev: true, r: reus.find(r => r.dados.data === c.data && r.dados.reuTipo !== 'Extraordinária') }))
    .concat(reus.filter(r => r.dados.reuTipo === 'Extraordinária' || !cal.some(c => c.data === r.dados.data)).map(r => ({ data: r.dados.data, r })))
    .sort((a, b) => (a.data || '').localeCompare(b.data || ''));
  const fr = freqCipa(d, reus);
  return `${cal.some(c => c.data) ? '<div class="c12 cbtns"><button type="button" data-doc="cartazReu"><em class="i i-imagem"></em> Cartaz com o calendário das reuniões (PDF)</button></div>' : ''}<div class="c12"><table class="list"><thead><tr><th>Data</th><th>Reunião</th><th>Situação</th></tr></thead><tbody>
    ${linhas.map(x => `<tr class="cl" ${x.r ? `data-reu="${esc(x.r.id)}"` : `data-nreu="${esc(x.data)}"`}><td style="white-space:nowrap">${fmtD(x.data)}</td><td>${x.r ? esc(x.r.dados.reuTipo || 'Ordinária') : 'Ordinária'}</td>
     <td>${x.r && x.r.dados.ata ? '<span class="tag s-ok">Ata lançada</span>' : x.data < h ? '<span class="tag s-nc">Sem ata</span>' : '<span class="tag s-pe">Prevista</span>'}</td></tr>`).join('') || '<tr><td colspan="3" class="hint">Monte o calendário na etapa Posse.</td></tr>'}</tbody></table></div>
   <div class="c12 cbtns"><button type="button" id="cExtra">+ Reunião extraordinária</button></div>
   <div class="c12"><label class="lbl">Controle de frequência (reuniões ordinárias com ata)</label>
    <table class="list"><thead><tr><th>Membro</th><th>Representação</th><th>Presenças</th><th>Faltas sem justificativa</th></tr></thead><tbody>
    ${fr.map(m => `<tr><td>${esc(m.nome)}</td><td>${repMembro(m)}</td><td>${m.pres}</td><td>${m.faltas >= 4 && m.tipo === 'Efetivo' ? `<span class="tag s-nc">${m.faltas} – ${m.faltas > 4 ? 'perdeu o mandato' : 'no limite'}</span>` : m.faltas}</td></tr>`).join('')}</tbody></table>
    <p class="hint">O titular que faltar a mais de quatro reuniões ordinárias sem justificativa perde o mandato e é substituído pelo suplente.</p></div>`;
}
function etapa6() {
  const d = PROC, tr = d.treino, ms = membrosCipa(d);
  if (!d.resultado) return '<div class="c12 hint">Disponível depois da apuração.</div>';
  if (!tr.carga && CARGA_CIPA[d.grau]) tr.carga = String(CARGA_CIPA[d.grau]);
  return `<div class="c12 hint">Carga horária mínima pela NR-5: ${CARGA_CIPA[d.grau] ? CARGA_CIPA[d.grau] + ' horas (grau de risco ' + d.grau + ')' : 'informe o grau de risco na etapa 1'}. O treinamento deve ser feito antes da posse${d.primeira ? ' (primeira CIPA: em até 30 dias após a posse)' : ''}.</div>
   ${inp('treino.ini', 'Início', 'c4', 'date')}${inp('treino.fim', 'Término', 'c4', 'date')}${inp('treino.carga', 'Carga horária (h)', 'c4', 'number')}
   <div class="c12 hint" id="cTrH" style="margin-top:-6px"></div>
   ${inp('treino.instrutor', 'Instrutor(a)', 'c4')}${inp('treino.modalidade', 'Modalidade', 'c4')}${inp('treino.local', 'Local', 'c4')}
   ${txa('treino.conteudo', 'Conteúdo programático', 'c12', 6)}
   <div class="c12"><label class="lbl">Representantes do empregador (indicados) – ${+d.efetivos || 0} efetivo(s) e ${+d.suplentes || 0} suplente(s)</label><div id="cEmpr"></div>
    <div class="hint" id="cEmprH" style="color:#8a5a00"></div></div>
   <div class="c12"><label class="lbl">Participantes (marque quem concluiu)</label><div class="opts" id="cTpL"></div></div>
   ${tr.concluidoEm ? (() => { const n = ms.filter(m => tr.presentes[m.nome]).length, c = cursoCipa(); return `<div class="c12 tconc"><div><b>Treinamento concluído</b> em ${fmtD(tr.fim || tr.ini)}. ${n === 1 ? '1 pessoa está' : n + ' pessoas estão'} no controle de validades e na matriz de treinamento.${c && c.dados.meses !== '' && c.dados.meses != null ? '' : ' Falta definir a validade do curso CIPA, em Treinamentos › Cursos.'}<br><span class="hint">Registrado por ${esc(tr.concluidoPor)} em ${fmtD(tr.concluidoEm)}.</span></div><div class="cbtns"><button type="button" class="sm" id="cTrV">Ver no controle</button><button type="button" class="sm" id="cTrR">Reabrir</button></div></div>`; })()
    : `<div class="c12 cbtns"><button type="button" class="pri" id="cTrC">✓ Treinamento concluído</button><span class="hint" style="align-self:center">Lança quem está marcado no controle de validades e na matriz de treinamento.</span></div>`}
   <div class="c12" id="cInsD">${blocoInsCipa(tr)}</div>
   <div class="c12 cbtns"><button type="button" data-doc="presTreino" ${ms.length ? '' : 'disabled'}><em class="i i-doc"></em> Lista de presença (PDF)</button><button type="button" data-doc="certificados" ${Object.values(tr.presentes).some(Boolean) && tr.ini ? '' : 'disabled'}><em class="i i-cap"></em> Certificados (PDF)</button></div>`;
}

/* "Treinamento concluído": a partir daí o próprio processo da CIPA alimenta o controle de validades e a matriz (ver eventosCipa) */
async function concluiTreino(refaz) {
  const d = PROC, tr = d.treino, ms = membrosCipa(d), ok = ms.filter(m => tr.presentes[m.nome]), falta = ms.filter(m => !tr.presentes[m.nome]), fim = tr.fim || tr.ini;
  if (!dataOk(tr.ini) || !dataOk(fim) || fim < tr.ini) return toast('Preencha as datas do treinamento.');
  if (!ok.length) return toast('Marque, em Participantes, quem concluiu o treinamento.', 5000);
  if (fim > hoje()) { const m = `O treinamento só termina em ${fmtD(fim)}.`; if (!ehTeste()) return toast(m + ' Conclua depois dessa data.', 6000); if (!(await confirma(m + ' Como esta é a empresa de teste, você pode continuar a simulação.', 'Continuar simulação'))) return; }
  if (!(await confirma(`${ok.length === 1 ? '1 pessoa vai' : ok.length + ' pessoas vão'} para o controle de validades e a matriz de treinamento, com a data de ${fmtD(fim)}.${falta.length ? ` Sem marcação, ficam de fora: ${falta.map(m => m.nome).join(', ')}.` : ''}`, 'Concluir treinamento'))) return;
  tr.concluidoEm = hoje(); tr.concluidoPor = S.user.nome; SUJO = true; if (!(await salvaProc(true))) { tr.concluidoEm = ''; return; }
  refaz(5); toast('Treinamento concluído. Já está no controle de validades e na matriz.', 5000);
}

/* ---------- eventos da tela do processo ---------- */
function linhasEdit(box, arr, cols, vazio, rot, muda) {
  const draw = () => {
    box.innerHTML = arr.map((row, i) => `<div class="crow">${cols.map(([k, l, t, opts]) => t === 'sel' ? `<select data-i="${i}" data-k="${k}" title="${l}">${opts.map(o => `<option ${row[k] === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`
      : `<input type="${t || 'text'}" data-i="${i}" data-k="${k}" placeholder="${l}" value="${esc(row[k])}">`).join('')}<button type="button" class="sm dan" data-del="${i}">✕</button></div>`).join('') + `<button type="button" class="sm add">${rot || '+ Adicionar'}</button>`;
    box.querySelectorAll('[data-k]').forEach(el => el.oninput = el.onchange = () => { const l = arr[+el.dataset.i], ant = l[el.dataset.k]; l[el.dataset.k] = el.value; SUJO = true; if (muda) muda(el.dataset.k, ant, el.value); });
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { arr.splice(+b.dataset.del, 1); SUJO = true; draw(); if (muda) muda(); });
    box.querySelector('.add').onclick = () => { arr.push(Object.assign({}, vazio)); draw(); };
  }; draw();
}
function ligaProc(pode, urnas, reus) {
  const d = PROC, v = $('#cpF');
  const rerender = i => { CIPA_ETAPA = i; const y = window.scrollY; renderProc(); window.scrollTo(0, y); };
  $$('#cpF [data-p]').forEach(el => el.oninput = el.onchange = () => { const k = el.dataset.p, ant = getPath(d, k); setPath(d, k, el.value); SUJO = true;
    if (el.type !== 'date') return;
    if (!el.value) d.auto[k] = '';   // apagou de propósito: fica em branco
    if (el.value !== ant && dataOk(el.value)) preencheDatas(d).forEach(m => $$(`#cpF [data-p="${m}"]`).forEach(x => { x.value = getPath(d, m); }));
    $$('#cpF input[type=date][data-p]').forEach(x => { const t = x.parentNode.querySelector('.prev'), v = ehPrev(d, x.dataset.p); if (t && !v) t.remove(); if (!t && v) x.insertAdjacentHTML('afterend', DICA_PREV); });
    sinaliza(pode, rerender); });
  $$('#cpF [data-ck]').forEach(el => el.onchange = () => { d[el.dataset.ck] = el.checked; if (d.primeira && !d.inicio) d.inicio = hoje(); if (el.dataset.ck === 'primeira') preencheDatas(d); SUJO = true; rerender(CIPA_ETAPA); });
  if ($('#cInsD')) {   // redesenha só este bloco, para não tirar o cursor do campo seguinte
    const des = () => { $('#cInsD').innerHTML = blocoInsCipa(d.treino); if (!pode) $$('#cInsD input').forEach(x => x.disabled = true); };
    $('#cInsD').onchange = e => { const k = e.target.dataset.td; if (!k) return; d.treino[k] = e.target.checked; SUJO = true; des(); };
    const ci = $('#cpF [data-p="treino.instrutor"]'); if (ci) ci.addEventListener('change', des);
  }
  $$('#cpF [data-c]').forEach(el => el.oninput = () => { const [i, k] = el.dataset.c.split('.'); d.candidatos[+i][k] = el.value; SUJO = true; if (el.type === 'date') sinaliza(pode, rerender); });
  if ($('#cTpL')) $('#cTpL').onchange = e => { d.treino.presentes[e.target.dataset.tp] = e.target.checked; SUJO = true; };
  $$('#cpF details.cet').forEach(x => x.addEventListener('toggle', () => { if (!x.open) return; CIPA_ETAPA = +x.dataset.et;
    if (CIPA_ETAPA === 3) { sugereMesa(d); ['mesaPres', 'mesaSec'].forEach(k => { $(`#cpF [data-p="eleicao.${k}"]`).value = d.eleicao[k] || ''; }); $('#lsMesa').innerHTML = d.comissao.filter(c => c.nome).map(c => `<option value="${esc(c.nome)}">`).join(''); }   // a comissão pode ter mudado na etapa 1
  }));
  $$('#cpF .cstep [data-go]').forEach(b => b.onclick = () => { CIPA_ETAPA = +b.dataset.go; renderProc(); const s = $(`details[data-et="${CIPA_ETAPA}"]`); if (s) s.scrollIntoView({ behavior: 'smooth' }); });
  linhasEdit($('#cCom'), d.comissao, [['nome', 'Nome'], ['funcao', 'Função']], { nome: '', funcao: '' }, '+ Membro da comissão');
  linhasEdit($('#cLoc'), d.edital.locais, [['local', 'Local (ex.: Escritório)'], ['ini', 'Início', 'time'], ['fim', 'Término', 'time']], { local: '', ini: '', fim: '' }, '+ Local/horário');
  if ($('#cEmpr')) linhasEdit($('#cEmpr'), d.posse.empregador, [['nome', 'Nome'], ['tipo', 'Tipo', 'sel', ['Efetivo', 'Suplente']]], { nome: '', tipo: 'Efetivo' }, '+ Representante do empregador', (k, ant, novo) => { if (k === 'nome' && ant && d.posse.presidente === ant) d.posse.presidente = novo; const pr = d.treino.presentes; if (k === 'nome' && ant !== novo && ant in pr) { pr[novo] = pr[ant]; delete pr[ant]; } atualizaPosse(); });
  if ($('#cEmpr')) atualizaPosse();
  if ($('#cCalL')) linhasEdit($('#cCalL'), d.posse.calendario, [['data', 'Data', 'date'], ['hora', 'Hora', 'time'], ['local', 'Local']], { data: '', hora: '', local: '' }, '+ Data');
  const ligaPrazos = () => {
    if ($('#cUsaVal')) { $('#cUsaVal').disabled = !pode; $('#cUsaVal').onclick = () => { d.mandatoManual = false; d.mandatoFim = vencCipa(S.empresaId); preencheDatas(d); SUJO = true; rerender(0); }; }
    if ($('#cPrev')) { $('#cPrev').disabled = !pode; $('#cPrev').onclick = () => { const n = preencheDatas(d, true).length; if (n) SUJO = true; rerender(0); toast(n ? `${n} data(s) preenchida(s). Confira nas etapas e salve.` : 'Nenhuma data em branco para preencher.', 4000); }; }
  }; ligaPrazos();
  if ($('#cUsaDim')) $('#cUsaDim').onclick = () => { const x = dimCipa(d.empregados, d.grau); d.efetivos = String(x.ef); d.suplentes = String(x.su); SUJO = true; rerender(0); };
  ['empregados', 'grau', 'mandatoFim', 'inicio', 'edital.sindicato'].forEach(k => $$(`#cpF [data-p="${k}"]`).forEach(el => ['change', 'blur'].forEach(ev => el.addEventListener(ev, () => setTimeout(() => {
    if (ev === 'blur' && (el.type !== 'date' || el.value)) return;
    if (el.type === 'date' && !dataOk(el.value) && (el.value || document.activeElement === el)) return;   // ainda digitando
    if (k === 'mandatoFim') { const v = d.primeira || d.resultado ? '' : vencCipa(S.empresaId); d.mandatoManual = !!d.mandatoFim && d.mandatoFim !== v; if (!d.mandatoFim) { d.mandatoFim = v; el.value = v; preencheDatas(d); } }
    if (k === 'mandatoFim' || k === 'inicio') {   // troca só o cronograma: redesenhar a tela cortaria a data no meio da digitação
      const t = document.createElement('div'); t.innerHTML = etapa1(); ['#cPz', '#cOr'].forEach(q => { if ($(q)) $(q).replaceWith(t.querySelector(q)); }); ligaPrazos(); return;
    }
    if (!el.isConnected) return;   // a tela já foi redesenhada (ex.: o campo perdeu o foco ao trocar de etapa)
    if ((k === 'empregados' || k === 'grau') && d.empregados && d.grau && (!d.efetivos || !d.dimOk)) { const x = dimCipa(d.empregados, d.grau); d.efetivos = String(x.ef); d.suplentes = String(x.su); }
    rerender(CIPA_ETAPA); }, 0)))));
  if ($('#cAddC')) $('#cAddC').onclick = () => { d.candidatos.push({ id: uid(), nome: '', apelido: '', funcao: '', setor: '', admissao: '', inscricao: hoje(), foto: null }); SUJO = true; rerender(2); };
  $$('#cpF [data-rmc]').forEach(b => b.onclick = async () => { if (d.resultado) return toast('A eleição já foi apurada.'); if (!(await confirma('Remover este candidato?', 'Remover'))) return; d.candidatos.splice(+b.dataset.rmc, 1); SUJO = true; rerender(2); });
  $$('#cpF [data-foto]').forEach(el => el.onchange = async () => {
    const f = el.files[0]; el.value = ''; if (!f) return;
    busy(true, 'Preparando foto…'); try { d.candidatos[+el.dataset.foto].foto = { chave: '', src: 'data:image/jpeg;base64,' + await fotoQuadrada(f) }; SUJO = true; rerender(2); } catch (x) { toast(x.message); } finally { busy(false); }
  });
  if ($('#cCal')) $('#cCal').onclick = () => {
    if (!d.posse.data) return toast('Informe a data da posse.');
    d.posse.calendario.splice(0, d.posse.calendario.length, ...Array.from({ length: 12 }, (_, i) => ({ data: addMeses(d.posse.data, i + 1), hora: d.posse.hora || '', local: d.posse.local || '' })));
    SUJO = true; rerender(6);
  };
  $$('#cpF [data-doc]').forEach(b => b.onclick = async () => { if (SUJO && pode && !(await salvaProc(true))) return; if (b.dataset.doc === 'estabilidade') return comunicadoEstab(d); docCipa(b.dataset.doc); });
  if ($('#cTrC')) $('#cTrC').onclick = () => concluiTreino(rerender);
  if ($('#cTrR')) $('#cTrR').onclick = async () => { if (!(await confirma('Reabrir o treinamento? Ele sai do controle de validades e da matriz até ser concluído de novo.', 'Reabrir'))) return; d.treino.concluidoEm = ''; d.treino.concluidoPor = ''; SUJO = true; await salvaProc(true); rerender(5); };
  if ($('#cTrV')) $('#cTrV').onclick = () => sairTela(() => trTela(S.empresaId, 'val'));
  if ($('#cUrna')) $('#cUrna').onclick = async () => { if (SUJO && pode && !(await salvaProc(true))) return; abrirUrna($('#cUrna').dataset.u); };
  if ($('#cApurar')) $('#cApurar').onclick = () => apurar();
  if ($('#cReap')) $('#cReap').onclick = async () => { if (!(await confirma('Desfazer a apuração? A votação volta a ficar aberta para novas urnas.', 'Desfazer'))) return; d.resultado = null; d.eleicao.hIni = ''; d.eleicao.hFim = ''; SUJO = true; await salvaProc(true); rerender(3); };
  $$('#cpF [data-reu]').forEach(tr => tr.onclick = () => sairTela(() => reuniaoForm(tr.dataset.reu)));
  $$('#cpF [data-nreu]').forEach(tr => tr.onclick = () => sairTela(() => reuniaoForm(null, tr.dataset.nreu, 'Ordinária')));
  if ($('#cExtra')) $('#cExtra').onclick = () => sairTela(() => reuniaoForm(null, hoje(), 'Extraordinária'));
  if (!pode) $$('#cpF input,#cpF textarea,#cpF select,#cpF .add,#cpF [data-del],#cpF [data-rmc],#cpF #cAddC,#cpF #cCal,#cpF #cTrC,#cpF #cTrR').forEach(x => x.disabled = true);
  const volta = () => sairTela(cipaLista);
  $('#cBack').onclick = volta; $('#cBack0').onclick = volta;
  if ($('#cSave')) $('#cSave').onclick = async () => { if (!(await salvaProc())) return; rerender(CIPA_ETAPA); const n = sinaisAbertos(d).length; if (n) toast(`Processo salvo, mas há ${n} data(s) fora do que a NR-5 pede. Veja os avisos embaixo das datas.`, 6000); };
  sinaliza(pode, rerender);
  if ($('#cDel')) $('#cDel').onclick = async () => { if (!(await confirma('Excluir este processo da CIPA (com urnas e reuniões)?', 'Excluir'))) return; for (const r of urnas.concat(reus)) await excluirRegistro(r); await excluirRegistro(S.registros.find(x => x.id === d.id)); SUJO = false; toast('Processo excluído'); cipaLista(); };
}
/* foto do candidato: recorte quadrado no centro (sai igual em qualquer tela e no PDF) */
async function fotoQuadrada(arq) {
  const url = URL.createObjectURL(arq);
  try {
    const im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = () => no(Error('Formato de foto não suportado.')); im.src = url; });
    const l = Math.min(im.width, im.height), c = document.createElement('canvas'); c.width = c.height = 600;
    c.getContext('2d').drawImage(im, (im.width - l) / 2, (im.height - l) / 2, l, l, 0, 0, 600, 600);
    return c.toDataURL('image/jpeg', .82).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}

/* ===================== URNA ELETRÔNICA ===================== */
/* A mesa (técnico) libera um voto por vez. O eleitor toca no candidato e confirma.
   O nome de quem votou não é registrado: fica na lista em papel, assinada antes do voto. A urna guarda só a quantidade, para o quórum;
   a contagem fica guardada só neste aparelho e sobe junto ao encerrar a urna. */
let URNA = null;
async function abrirUrna(urnaId) {
  const d = PROC;
  if (!urnaId) {
    if (await barra(travaVoto(d))) return;
    urnaId = uid();
    const n = urnasDe(d.id).length + 1;
    await salvarRegistro('cipa', urnaId, d.edital.eleicaoData || hoje(), { tipo: 'urna', proc: d.id, nome: 'Urna ' + n, status: 'aberta', votos: {}, qtd: 0, aberta: new Date().toISOString() });
    localStorage.setItem('urna:' + d.id, urnaId);
  }
  const r = S.registros.find(x => x.id === urnaId);
  URNA = { id: urnaId, proc: d, dados: JSON.parse(JSON.stringify(r.dados)), votos: (await kv.get('votos:' + urnaId)) || {} };
  SUJO = false; telaMesa();
}
const normNome = s => norm(String(s || '')).replace(/\s+/g, ' ').trim();
function urnaBox(html) { let b = $('#urna'); if (!b) { b = document.createElement('div'); b.id = 'urna'; document.body.appendChild(b); } b.innerHTML = html; document.body.classList.add('emUrna'); return b; }
function fecharUrnaBox() { const b = $('#urna'); if (b) b.remove(); document.body.classList.remove('emUrna'); }
function telaMesa() {
  const d = URNA.proc, u = URNA.dados, emp = +d.empregados || 0, meus = votosUrna(), tot = urnasDe(d.id).reduce((s, x) => s + (x.id === URNA.id ? meus : nUrna(x.dados)), 0);
  urnaBox(`<div class="umesa"><div class="uhead"><img src="img/logo-doc.png" alt=""><div><b>Mesa receptora – ${esc(u.nome)}</b><span>${esc(titG(d))} · ${esc(nomeEmp(empresa(S.empresaId)))}</span></div></div>
   <div class="ucont"><div><b>${meus}</b><span>votos nesta urna</span></div><div><b>${tot}</b><span>votos no total</span></div><div><b>${emp ? (tot / emp * 100).toFixed(1).replace('.', ',') + '%' : '—'}</b><span>participação</span></div></div>
   <button class="pri ubig" id="uLib">Liberar voto</button>
   <p class="hint">Confira a identificação, colha a assinatura na lista de votação e só então entregue o aparelho. A tela volta para a mesa depois do voto.</p>
   <div class="ubar"><button id="uSai">Pausar e sair</button><button class="dan" id="uEnc">Encerrar esta urna</button></div></div>`);
  $('#uLib').onclick = async () => {
    const t = travaVoto(d, u); if (t && !ehTeste()) return toast(t, 6000);   // na simulação, a pergunta já foi feita ao abrir a urna
    if (emp && tot >= emp && !(await confirma(`Já há ${tot} voto(s) para ${emp} empregado(s). Confira a lista assinada antes de continuar. Liberar mais um voto?`, 'Liberar'))) return;
    telaVoto();
  };
  $('#uSai').onclick = () => { fecharUrnaBox(); URNA = null; cipaProc(d.id, 3); };
  $('#uEnc').onclick = async () => {
    if (!(await confirma(`Encerrar a ${u.nome}? Ela tem ${meus} voto(s): confira se a lista assinada tem o mesmo número de assinaturas. Depois de encerrada ela não recebe mais votos.`, 'Encerrar urna'))) return;
    await gravaUrna('encerrada'); fecharUrnaBox(); toast('Urna encerrada'); const pid = d.id; URNA = null;
    if (navigator.onLine) { busy(true, 'Enviando…'); await esperarSync(); busy(false); }
    await cipaProc(pid, 3);
    if (urnasDe(pid).every(x => x.dados.status === 'encerrada') && await confirma('Todas as urnas estão encerradas. Apurar agora?', 'Apurar')) apurar();
  };
}
function cartaoCand(c, num) {
  return `<button class="ucard" data-vc="${esc(c.id)}">${c.foto && c.foto.src ? `<img src="${c.foto.src}" alt="">` : `<span class="usem">${esc((c.apelido || c.nome || '?').trim()[0] || '?')}</span>`}<b>${esc(c.apelido || c.nome)}</b><span>${esc([c.funcao, c.setor].filter(Boolean).join(' · '))}</span></button>`;
}
function telaVoto() {
  const d = URNA.proc, cs = d.candidatos.slice().sort((a, b) => (a.apelido || a.nome).localeCompare(b.apelido || b.nome));
  urnaBox(`<div class="uvoto"><div class="uhead"><img src="img/logo-doc.png" alt=""><div><b>Eleição da ${esc(elG(d))}</b><span>Toque na foto do seu candidato</span></div></div>
   <div class="ugrid">${cs.map(cartaoCand).join('')}<button class="ucard ubranco" data-vc="branco"><span class="usem">∅</span><b>Voto em branco</b><span>&nbsp;</span></button></div>
   <button class="ucanc" id="uCanc">Cancelar (mesa)</button></div>`);
  $$('#urna [data-vc]').forEach(b => b.onclick = () => confirmaVoto(b.dataset.vc));
  $('#uCanc').onclick = async () => { if (await confirma('Cancelar este voto e voltar para a mesa? Nada será registrado.', 'Voltar à mesa')) telaMesa(); };
}
function confirmaVoto(cid) {
  const c = URNA.proc.candidatos.find(x => x.id === cid);
  urnaBox(`<div class="uvoto uconf"><h2>Confirma o seu voto?</h2>
   ${c ? `<div class="ucard grande">${c.foto && c.foto.src ? `<img src="${c.foto.src}" alt="">` : `<span class="usem">${esc((c.apelido || c.nome)[0])}</span>`}<b>${esc(c.apelido || c.nome)}</b><span>${esc([c.funcao, c.setor].filter(Boolean).join(' · '))}</span></div>` : '<div class="ucard grande ubranco"><span class="usem">∅</span><b>Voto em branco</b></div>'}
   <div class="ubar"><button class="ubig" id="uCor">Corrigir</button><button class="pri ubig" id="uConf">Confirmar</button></div></div>`);
  $('#uCor').onclick = () => telaVoto();
  $('#uConf').onclick = async () => {
    $('#uConf').disabled = true;
    URNA.votos[cid] = (URNA.votos[cid] || 0) + 1;
    await kv.set('votos:' + URNA.id, URNA.votos);              // guardado no aparelho antes de qualquer coisa
    await gravaUrna();
    urnaBox('<div class="uvoto uok"><div>✔</div><h2>Voto registrado</h2><p>Obrigado! Devolva o aparelho à mesa.</p></div>');
    setTimeout(() => { if (URNA) telaMesa(); }, 2500);
  };
}
/* votos já dados nesta urna */
const votosUrna = () => Object.values(URNA.votos).reduce((a, b) => a + b, 0);
/* grava a urna: a quantidade de votos sempre; em quem votaram, só quando encerra */
async function gravaUrna(status) {
  const u = URNA.dados;
  if (status) { u.status = status; u.encerrada = new Date().toISOString(); u.votos = Object.assign({}, URNA.votos); }
  u.qtd = votosUrna(); const pub = Object.assign({}, u);
  await salvarRegistro('cipa', URNA.id, URNA.proc.edital.eleicaoData || hoje(), pub, null, !status);
  if (!status) sincronizarDepois();
}
let syncUrnaT = null;
function sincronizarDepois() { clearTimeout(syncUrnaT); syncUrnaT = setTimeout(() => sincronizar(), 20000); }

/* ---------- apuração automática ---------- */
async function apurar() {
  const d = PROC; if (!d || !d.id) return;
  if (navigator.onLine) { busy(true, 'Buscando as urnas…'); await sincronizar(); await esperarSync(); busy(false); }
  const urnas = urnasDe(d.id);
  if (dataOk(d.edital.eleicaoData) && hoje() < d.edital.eleicaoData && await barra(`A eleição é em ${fmtD(d.edital.eleicaoData)}. A apuração só pode ser feita a partir desse dia.`)) return;
  const abertas = urnas.filter(u => u.dados.status !== 'encerrada');
  if (!urnas.length) return toast('Nenhuma urna foi aberta.');
  if (!(+d.efetivos > 0)) { CIPA_ETAPA = 0; renderProc(); return toast('Antes de apurar, preencha na etapa 1 o número de efetivos e suplentes. É ele que define quem foi eleito.', 7000); }
  if (abertas.length) return toast(`Ainda há ${abertas.length} urna(s) recebendo votos: ${abertas.map(u => u.dados.nome).join(', ')}. Encerre-as no aparelho em que foram abertas.`, 6000);
  const tv = totaisUrnas(urnas), emp = +d.empregados || 0, n = tv.n, pct = emp ? n / emp * 100 : 100;
  if (emp && pct < 50 && !(d.eleicao.prorrogada && pct >= 100 / 3)) {
    const msg = d.eleicao.prorrogada
      ? `Participação de ${pct.toFixed(1).replace('.', ',')}% – abaixo de 1/3 dos empregados mesmo após a prorrogação. A eleição não pode ser apurada.`
      : `Participação de ${pct.toFixed(1).replace('.', ',')}% – abaixo de 50% dos empregados. Pela NR-5 os votos não são apurados e a votação é prorrogada para o dia seguinte (valendo então com no mínimo 1/3).`;
    if (!d.eleicao.prorrogada && await confirma(msg + ' Prorrogar agora?', 'Prorrogar votação')) { d.eleicao.prorrogada = true; await salvaProc(true); toast('Votação prorrogada. Abra uma nova urna para continuar.', 5000); renderProc(); }
    else if (d.eleicao.prorrogada) toast(msg, 7000);
    return;
  }
  const votos = d.candidatos.map(c => ({ id: c.id, votos: tv.votos[c.id] || 0, adm: c.admissao || '9999' }));
  votos.sort((a, b) => b.votos - a.votos || a.adm.localeCompare(b.adm));
  const empates = votos.some((x, i) => i && x.votos === votos[i - 1].votos && x.votos > 0);
  const ef = +d.efetivos || 0, su = +d.suplentes || 0, comVoto = votos.filter(x => x.votos > 0);
  const total = Object.values(tv.votos).reduce((a, b) => a + b, 0);
  d.resultado = { em: new Date().toISOString(), votantes: n, empregados: emp, pct, total, brancos: tv.votos.branco || 0, empates,
    votos: votos.map(x => ({ id: x.id, votos: x.votos })), efetivos: comVoto.slice(0, ef).map(x => x.id), suplentes: comVoto.slice(ef, ef + su).map(x => x.id) };
  if (total !== n) toast(`Atenção: ${n} votante(s) e ${total} voto(s) contados.`, 6000);
  d.eleicao.hIni = ''; d.eleicao.hFim = ''; horasApuracao(d); preencheDatas(d);
  await salvaProc(true);
  toast('Votação apurada', 3000);
  CIPA_ETAPA = 4; renderProc();
}

/* ===================== REUNIÕES ===================== */
let REU = null;
function reuniaoForm(id, data, tipo) {
  VIEW = null;
  const r = id ? S.registros.find(x => x.id === id) : null, d = PROC;
  REU = r ? JSON.parse(JSON.stringify(r.dados)) : { tipo: 'reuniao', proc: d.id, data: data || hoje(), reuTipo: tipo || 'Ordinária', hIni: '', hFim: '', local: (d.posse.calendario.find(c => c.data === data) || {}).local || d.posse.local || '', pauta: '', discussao: '', deliberacoes: [{ acao: '', resp: '', prazo: '', status: 'Pendente' }], presenca: {}, convidados: '', ata: false };
  REU.id = id; SUJO = false;
  const pode = r ? podeEditar(r) : perm().lancar, ms = membrosCipa(d);
  $('#view').innerHTML = `<div class="ttl"><button id="rBack0"><em class="i i-volta"></em> Processo</button><h2>Reunião ${esc(REU.reuTipo.toLowerCase())} – ${fmtD(REU.data)}</h2></div>
   <div class="sec"><h2>${esc(titG(d))}</h2><div class="in">
    <div class="f c6"><label>Data</label><input type="date" data-r="data" value="${esc(REU.data)}"></div><div class="f c6"><label>Início</label><input type="time" data-r="hIni" value="${esc(REU.hIni)}"></div>
    <div class="f c6"><label>Término</label><input type="time" data-r="hFim" value="${esc(REU.hFim)}"></div><div class="f c6"><label>Tipo</label><select data-r="reuTipo">${['Ordinária', 'Extraordinária'].map(t => `<option ${REU.reuTipo === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="f c12"><label>Local</label><input data-r="local" value="${esc(REU.local)}"></div>
    <div class="f c12"><label>Pauta</label><textarea data-r="pauta" rows="3">${esc(REU.pauta)}</textarea></div>
    <div class="f c12"><label>Assuntos tratados / discussão</label><textarea data-r="discussao" rows="5">${esc(REU.discussao)}</textarea></div>
    <div class="f c12"><label>Convidados</label><input data-r="convidados" value="${esc(REU.convidados)}"></div>
   </div></div>
   <div class="sec"><h2>Deliberações (entram no Plano de ação integrado)</h2><div class="in"><div class="c12 rows" id="rDel"></div></div></div>
   <div class="sec"><h2>Presença</h2><div class="in"><div class="c12">${ms.map(m => `<div class="cpres"><span><b>${esc(m.nome)}</b><br><span class="hint">${repMembro(m)}</span></span>
     <select data-pr="${esc(m.nome)}"><option value=""></option><option value="P" ${REU.presenca[m.nome] === 'P' ? 'selected' : ''}>Presente</option><option value="F" ${REU.presenca[m.nome] === 'F' ? 'selected' : ''}>Falta</option><option value="J" ${REU.presenca[m.nome] === 'J' ? 'selected' : ''}>Falta justificada</option></select></div>`).join('') || '<span class="hint">Sem membros (conclua a posse).</span>'}</div></div></div>
   <div class="formbar">${id && perm().excluir ? '<button class="dan" id="rDel0">Excluir</button>' : ''}<div style="flex:1"></div><button id="rBack">Voltar</button>${id ? '<button id="rPdf"><em class="i i-doc"></em> Ata e lista de presença (PDF)</button>' : ''}${pode ? '<button class="pri" id="rSave">Salvar ata</button>' : ''}</div>`;
  $$('[data-r]').forEach(el => el.oninput = el.onchange = () => { REU[el.dataset.r] = el.value; SUJO = true; });
  $$('[data-pr]').forEach(el => el.onchange = () => { REU.presenca[el.dataset.pr] = el.value; SUJO = true; });
  CUR = REU; rowsTable('rDel', 'deliberacoes', [['acao', 'Ação / deliberação', 'text'], ['resp', 'Responsável', 'text'], ['prazo', 'Prazo', 'date'], ['status', 'Status', 'sel']], { acao: '', resp: '', prazo: '', status: 'Pendente' });
  if (!pode) $$('#view input,#view textarea,#view select').forEach(x => x.disabled = true);
  const volta = () => sairTela(() => cipaProc(d.id, 8));
  $('#rBack').onclick = volta; $('#rBack0').onclick = volta;
  const salva = async () => {
    const dados = Object.assign({}, REU); delete dados.id; dados.ata = !!(String(REU.pauta).trim() || String(REU.discussao).trim()); dados.deliberacoes = (REU.deliberacoes || []).filter(x => x.acao);
    const rec = await salvarRegistro('cipa', REU.id, REU.data, dados); REU.id = rec.id; SUJO = false; return rec;
  };
  if ($('#rSave')) $('#rSave').onclick = async () => { await salva(); toast('Ata salva'); reuniaoForm(REU.id); };
  if ($('#rPdf')) $('#rPdf').onclick = async () => { if (SUJO && pode) await salva(); docCipa('ataReuniao', REU); };
  if ($('#rDel0')) $('#rDel0').onclick = async () => { if (!(await confirma('Excluir esta reunião?', 'Excluir'))) return; await excluirRegistro(S.registros.find(x => x.id === id)); SUJO = false; cipaProc(d.id, 8); };
  window.scrollTo(0, 0);
}

/* ===================== DOCUMENTOS (PDF) ===================== */
const CSS_DOC = `<style>
 .cdoc{font-family:Arial,Helvetica,sans-serif;color:#1d2b26;background:#fff;font-size:10.5pt;line-height:1.55}
 .cdoc *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
 .cdoc .ch{display:flex;align-items:center;gap:14px;border-bottom:2px solid #007f68;padding-bottom:8px;margin-bottom:18px}.cdoc .ch img{height:32px}
 .cdoc .ch div{flex:1}.cdoc .ch b{display:block;font-size:10pt}.cdoc .ch span{font-size:8.5pt;color:#5d6b66}
 .cdoc h1{text-align:center;font-size:14pt;margin:8px 0 18px;letter-spacing:.02em}
 .cdoc p{text-align:justify;margin:0 0 10px}
 .cdoc table{width:100%;border-collapse:collapse;margin:8px 0 14px;font-size:9.5pt}.cdoc th,.cdoc td{border:1px solid #9aa8a3;padding:6px 8px;text-align:left;vertical-align:middle}
 .cdoc th{background:#e8f0ed;font-size:8.5pt;text-transform:uppercase}
 .cdoc .ass{display:flex;flex-wrap:wrap;gap:30px 40px;margin-top:46px}.cdoc .ass div{position:relative;flex:1 1 40%;border-top:1px solid #333;padding-top:4px;text-align:center;font-size:9pt}
 .cdoc.of{padding:4mm 14mm 0;font-size:11.5pt;line-height:1.7}.cdoc.of p{margin:0 0 14px}.cdoc.of h1{font-size:16pt;margin:26px 0 28px}.cdoc.of .ass{margin-top:80px}.cdoc.of .ass div{font-size:10.5pt}
 .cdoc .cemp{margin-bottom:22px;padding-bottom:9px;border-bottom:2px solid #007f68;line-height:1.4}.cdoc .cemp b{display:block;font-size:13pt}.cdoc .cemp span{font-size:10pt;color:#4f5d57}
 .cdoc.ae1{line-height:1.45}.cdoc.ae1 th,.cdoc.ae1 td{padding:4px 8px}.cdoc.ae1 .cemp{margin-bottom:12px}.cdoc.ae1 h1{margin-bottom:12px}
 .cdoc.ae2{font-size:10pt;line-height:1.36}.cdoc.ae2 th,.cdoc.ae2 td{padding:2px 7px}.cdoc.ae2 p{margin-bottom:6px}.cdoc.ae2 table{margin:4px 0 8px}.cdoc.ae2 .cemp{margin-bottom:8px}.cdoc.ae2 h1{margin:4px 0 8px}
 .cdoc.co1{line-height:1.34!important}.cdoc.co1 .cemp{margin-bottom:6px}.cdoc.co1 h1{margin:2px 0 10px}.cdoc.co1 p{margin-bottom:6px}.cdoc.co1 td,.cdoc.co1 th{padding-top:4px;padding-bottom:4px}
 .cdoc.co2{font-size:9.5pt!important;line-height:1.27!important}.cdoc.co2 .cemp{margin-bottom:2px}.cdoc.co2 h1{margin:0 0 8px;font-size:13pt}.cdoc.co2 p{margin-bottom:5px}.cdoc.co2 table{font-size:9pt}.cdoc.co2 td,.cdoc.co2 th{padding-top:3px;padding-bottom:3px}
 .cdoc .pq{page-break-inside:avoid}.cdoc .quebra{page-break-before:always}
</style>`;
function cabDoc() { const e = empresa(S.empresaId) || {}; return `<div class="ch"><img src="img/logo-doc.png"><div><b>${esc(e.razao || nomeEmp(e))}</b><span>${e.cnpj ? 'CNPJ ' + esc(e.cnpj) : ''}</span></div></div>`; }
/* documentos da CIPA: nome da empresa acima da linha verde; a marca da Romseg vai pequena no rodapé, à direita, em todas as páginas (pdfHtml) */
function cabLogo() { const e = empresa(S.empresaId) || {}; return `<div class="cemp" data-marca><b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `<span>CNPJ ${esc(e.cnpj)}</span>` : ''}</div>`; }
async function pdfHtml(html, nome, paisagem, aperta) {   // aperta: classes que vão compactando o documento até caber em uma página
  busy(true, 'Gerando PDF…'); const w = document.createElement('div');
  try {
    await libPdf();
    w.style.cssText = `position:fixed;left:-12000px;top:0;width:${paisagem ? 281 : 194}mm;background:#fff`; w.innerHTML = html; document.body.appendChild(w);
    await Promise.all([...w.querySelectorAll('img')].map(i => i.complete ? 1 : new Promise(z => { i.onload = i.onerror = z; })));
    const doc = w.firstElementChild, marca = !!doc.querySelector('[data-marca]'), pe = marca ? 14 : 8, um = ((paisagem ? 202 : 289) - pe) * 96 / 25.4 - 6; for (const c of aperta || []) { if (doc.scrollHeight <= um) break; doc.classList.remove(...aperta); doc.classList.add(c); }
    const pdf = html2pdf().set({ margin: [8, 8, pe, 8], filename: nome, image: { type: 'jpeg', quality: 0.92 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0, windowWidth: document.documentElement.clientWidth },
      jsPDF: { unit: 'mm', format: 'a4', orientation: paisagem ? 'landscape' : 'portrait' }, pagebreak: { mode: ['css'], before: '.quebra', avoid: ['.pq', 'tr'] } }).from(w.firstElementChild);
    if (marca) { const logo = await urlDados('img/logo-doc.png'); await pdf.toPdf().get('pdf').then(q => { const L = q.internal.pageSize.getWidth(), H = q.internal.pageSize.getHeight(); for (let n = 1; n <= q.internal.getNumberOfPages(); n++) { q.setPage(n); q.addImage(logo, 'PNG', L - 8 - 27, H - 12.5, 27, 6.4, 'marca', 'FAST'); } }); }
    await pdf.save();
    toast('PDF baixado: ' + nome); return true;
  } catch (x) { toast(x.message || 'Erro ao gerar o PDF', 5000); return false; }
  finally { w.remove(); busy(false); }
}
const nomeArq = (t, d) => t + '_' + String(nomeEmp(empresa(S.empresaId))).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '_' + (d.primeira ? 'Primeira' : String(d.gestao || '').replace('/', '-')) + '.pdf';
/* RG e CPF do instrutor no certificado da CIPA: a escolha fica no processo (treino.iRg, iCpf); sem ela, só sai se o cadastro mandar */
const docInsCipa = tr => { const i = instrPorNome(tr.instrutor), v = (k, c) => typeof tr[k] === 'boolean' ? tr[k] : i[c] === true; return { rg: v('iRg', 'verRg'), cpf: v('iCpf', 'verCpf') }; };
const blocoInsCipa = tr => { const i = instrPorNome(tr.instrutor), v = docInsCipa(tr); return i.nome ? `<label class="lbl">Mostrar no certificado, do instrutor (${esc(i.nome)})</label>${ckDocs(v, 'q', 'i')}${faltaDoc(v, i)}` : ''; };
const instrPorNome = nome => { const d = (instrutores().find(x => nome && mesmoNome(x.dados.nome, nome)) || { dados: {} }).dados; return comQual(d, d.cipaQ); };
/* Assinaturas nos documentos da CIPA: ficam no processo (assDoc), uma por documento e por pessoa. "ct" é o conteúdo assinado:
   se o documento mudar, a assinatura não sai até o dono gerar de novo. Devolve { nome: imagem } */
const resumoDoc = t => { let a = 5381, b = 52711; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = (a * 33 ^ c) >>> 0; b = (b * 31 + c) >>> 0; } return a.toString(36) + b.toString(36) + t.length.toString(36); };
async function assDocCipa(tipo, nomes, conteudo) {
  const d = PROC, g = Object.assign({}, d.assDoc), ct = resumoDoc(conteudo), out = {}, mudou = []; let muda = false;
  for (const nome of new Set(nomes.map(n => String(n || '').trim()).filter(Boolean))) {
    const k = tipo + ':' + norm(nome).replace(/\s+/g, ' '), a = g[k];
    if (a && a.ct === ct) { out[nome] = (await obterMidias([a.chave]))[a.chave] || ''; continue; }
    const m = assGuarda(nome);
    if (m) { out[nome] = m.src; if (d.id && podeProc()) { g[k] = { chave: await guardarMidia(m.src.split(',')[1], 'image/png', d.id), por: m.por, porId: m.porId, em: m.em, ct }; muda = true; } }
    else if (a) mudou.push(a.por);
  }
  if (muda) { d.assDoc = g; await salvaProc(true); }
  if (mudou.length) toast(`O documento mudou depois de assinado por ${mudou.join(' e ')}: sai com o espaço em branco até a própria pessoa gerar de novo.`, 7000);
  return out;
}
function docCipa(tipo, extra, sigs) {
  const d = PROC, ed = d.edital, e = empresa(S.empresaId) || {}, razao = esc(e.razao || nomeEmp(e)), r = d.resultado, po = d.posse, el = d.eleicao;
  const assina = [], sigDe = n => { assina.push(n); return sigImg((sigs || {})[String(n || '').trim()]); };
  const linhaAss = (nome, cargo) => `<div>${sigDe(nome)}${esc(nome) || '&nbsp;'}<br><b>${esc(cargo)}</b></div>`;
  let html = '', nome = '', pais = false;
  if (tipo === 'comissao') {
    const cs = d.comissao.filter(c => String(c.nome || '').trim()), c = d.comEl, ci = ed.cidade || e.cidade; if (!cs.length) return toast('Preencha os nomes da comissão eleitoral, nesta etapa, antes de gerar o documento.', 5000);
    nome = nomeArq('Comissao_eleitoral_CIPA', d);
    const quem = `empresa <b>${razao}</b>${e.cnpj ? ', CNPJ <b style="white-space:nowrap">' + esc(e.cnpj) + '</b>' : ''}`, fim = `a Comissão Eleitoral, responsável por organizar e acompanhar o processo eleitoral da Comissão Interna de Prevenção de Acidentes e de Assédio – CIPA${d.primeira ? '' : ', Gestão ' + esc(d.gestao)}`;
    html = `<div class="cdoc of ce">${CSS_DOC}<style>.cdoc.ce{font-size:11pt;line-height:1.55}.cdoc.ce h1{margin:18px 0 20px;font-size:15pt;line-height:1.35}.cdoc.ce p{margin-bottom:10px}.cdoc.ce td{height:34px}.cdoc.ce .at p{margin:0 0 5px;padding-left:18px;text-indent:-18px}.cdoc.ce .ass{margin-top:64px}.cdoc.ce .ass div{font-size:10pt}</style>${cabLogo()}
     <p style="text-align:right">${esc(ci) || '________'}, ${dataLonga(c.data)}.</p><h1>CONSTITUIÇÃO DA COMISSÃO ELEITORAL<br><span style="font-size:11pt;font-weight:normal">Processo eleitoral da ${esc(elG(d))}</span></h1>
     <p>Fica constituída nesta data, na ${quem}, ${fim}, conforme a Norma Regulamentadora NR-5, item 5.5.2.</p>
     <p style="margin-top:16px"><b>Membros da comissão eleitoral</b></p><table><thead><tr><th style="width:42%">Nome</th><th style="width:24%">Função</th><th>Assinatura</th></tr></thead><tbody>${cs.map(x => `<tr><td>${esc(x.nome)}</td><td>${esc(x.funcao)}</td><td></td></tr>`).join('')}</tbody></table>
     <div class="at pq"><p style="padding:0;text-indent:0;margin-top:14px"><b>Cabe à comissão eleitoral</b></p>${['divulgar o edital de convocação e os prazos da eleição a todos os empregados;', 'receber as inscrições dos candidatos, com entrega de comprovante;', 'organizar a votação, por voto secreto, e garantir a participação dos empregados;', 'apurar os votos, com acompanhamento de representante da empresa e dos empregados;', 'registrar o resultado em ata e guardar os documentos da eleição.'].map((t, i) => `<p>${'abcde'[i]}) ${t}</p>`).join('')}</div>
     <div class="ass pq">${d.primeira ? `<div style="flex:0 1 60%;margin:0 auto">${esc(c.rep) || '&nbsp;'}<br><b>Representante da empresa</b></div>` : `<div>${esc(c.pres) || '&nbsp;'}<br><b>Presidente da CIPA</b></div><div>${esc(c.vice) || '&nbsp;'}<br><b>Vice-Presidente da CIPA</b></div>`}</div></div>`;
  } else if (tipo === 'edital') {
    nome = nomeArq('Edital_CIPA', d);
    // dia, horário e local na mesma frase; com mais de um local, cada um com o seu horário
    const hv = x => `das <b>${esc(x.ini) || '__:__'}</b> às <b>${esc(x.fim) || '__:__'}</b>`, lv = ed.locais.filter(x => x.local);
    const ondeVota = !lv.length ? 'no horário das __:__ às __:__, no local ____________________' : lv.length === 1 ? `no horário ${hv(lv[0])}, no local <b>${esc(lv[0].local)}</b>` : 'nos seguintes locais e horários: ' + lv.map(x => `<b>${esc(x.local)}</b>, ${hv(x)}`).join('; ');
    html = `<div class="cdoc of">${CSS_DOC}${cabLogo()}<p style="text-align:right">${esc(ed.cidade) || '________'}, ${dataLonga(ed.data)}.</p><h1>EDITAL DE CONVOCAÇÃO</h1>
     <p>Ficam convocados os empregados da empresa <b>${razao}</b>${e.cnpj ? ', CNPJ <b style="white-space:nowrap">' + esc(e.cnpj) + '</b>,' : ''} para a eleição dos membros da Comissão Interna de Prevenção de Acidentes e de Assédio – CIPA${d.primeira ? '' : ', Gestão ' + esc(d.gestao)}, de acordo com a Norma Regulamentadora NR-5, a ser realizada por voto secreto no dia <b>${dataLonga(ed.eleicaoData)}</b>, ${ondeVota}.</p>
     <p>As inscrições estarão abertas no dia ${dataLonga(ed.inscIni)} e serão encerradas no dia ${dataLonga(ed.inscFim)}. Todo e qualquer empregado, independentemente de setor ou filiação sindical, poderá se candidatar; os interessados deverão dirigir-se ao ${esc(ed.inscLocal) || '________'}.</p>
     <p>Atenciosamente,</p><div class="ass" style="justify-content:center"><div style="flex:0 1 60%">${sigDe(ed.assNome)}${esc(ed.assNome) || '&nbsp;'}<br><b>${esc(ed.assCargo)}</b></div></div></div>`;
  } else if (tipo === 'ficha') {   // em branco, para a empresa imprimir; a parte de baixo é o comprovante do candidato (NR-5, 5.5.3, "c")
    nome = nomeArq('Ficha_inscricao_CIPA', d);
    const per = ed.inscIni && ed.inscFim ? `de ${fmtD(ed.inscIni)} a ${fmtD(ed.inscFim)}` : 'de ____/____/______ a ____/____/______', el0 = ed.eleicaoData ? fmtD(ed.eleicaoData) : '____/____/______';
    const cp = (t, w) => `<div style="flex:0 1 ${w}%"><span>${t}</span></div>`;
    html = `<div class="cdoc of fi">${CSS_DOC}<style>
      .cdoc.fi{font-size:10.5pt;line-height:1.45;padding-top:0}.cdoc.fi p{margin:0 0 8px}.cdoc.fi h1{font-size:14pt;margin:4px 0 12px;line-height:1.35}.cdoc.fi .cemp{margin-bottom:8px}
      .fi .ln{display:flex;gap:14px;margin-bottom:12px}.fi .ln>div{flex-grow:1!important;border-bottom:1px solid #333;height:46px}.fi .ln span{font-size:8.5pt;color:#4f5d57}
      .cdoc.fi .ass{margin-top:54px;gap:30px}.cdoc.fi .ass div{font-size:9pt}.fi .corte{border-top:1.5px dashed #7c8a85;margin:38px 0 26px;text-align:center;height:0}.fi .corte span{position:relative;top:-9px;background:#fff;padding:0 10px;font-size:8.5pt;color:#5d6b66}</style>
     ${cabLogo()}<h1>FICHA DE INSCRIÇÃO DE CANDIDATO À CIPA<br><span style="font-size:11pt;font-weight:normal">Representante dos empregados – ${esc(rotG(d))}</span></h1>
     <p>Inscrições ${per}${ed.inscLocal ? ', no ' + esc(ed.inscLocal) : ''}. Eleição em ${el0}.</p>
     <div><div><div class="ln">${cp('Nome completo', 100)}</div><div class="ln">${cp('Como quer aparecer na urna (nome ou apelido)', 100)}</div><div class="ln">${cp('Função', 50)}${cp('Setor', 50)}</div></div></div>
     <div class="ln">${cp('Matrícula', 34)}${cp('Data de admissão', 33)}${cp('Data da inscrição', 33)}</div>
     <p style="margin-top:12px">Declaro que quero me candidatar a representante dos empregados na Comissão Interna de Prevenção de Acidentes e de Assédio – CIPA desta empresa, que as informações acima são verdadeiras e que autorizo o uso do meu nome e da minha foto, tirada na inscrição, no material desta eleição.</p>
     <div class="ass"><div>Assinatura do candidato</div><div>Recebido por (nome e assinatura)</div></div>
     <div class="corte"><span>recorte aqui</span></div>
     <p style="text-align:center;font-size:11.5pt"><b>COMPROVANTE DE INSCRIÇÃO – CIPA${d.primeira ? '' : ', GESTÃO ' + esc(d.gestao)}</b></p>
     <p style="text-align:center">${razao}${e.cnpj ? ' · CNPJ ' + esc(e.cnpj) : ''}</p>
     <div class="ln">${cp('Candidato', 66)}${cp('Data da inscrição', 34)}</div>
     <p>Inscrição recebida para a eleição de ${el0}. Todos os empregados inscritos têm garantia de emprego até a eleição (NR-5, item 5.5.3, alínea “d”).</p>
     <div class="ass" style="justify-content:center;margin-top:50px"><div style="flex:0 1 60%">Recebido por (nome e assinatura)</div></div></div>`;
  } else if (tipo === 'inscritos') {
    nome = nomeArq('Inscritos_CIPA', d);
    html = `<div class="cdoc">${CSS_DOC}${cabLogo()}<h1>RELAÇÃO DOS CANDIDATOS INSCRITOS<br><span style="font-size:11pt;font-weight:normal">${esc(titG(d))}</span></h1>
     <p>Conforme o edital de convocação, encerrado o período de inscrição em ${fmtD(ed.inscFim) || '__/__/____'}, ficam relacionados os empregados inscritos para a eleição de ${fmtD(ed.eleicaoData) || '__/__/____'}:</p>
     <table><thead><tr><th>Nº</th><th>Nome</th><th>Função</th><th>Setor</th><th>Inscrição</th></tr></thead><tbody>${d.candidatos.slice().sort((a, b) => a.nome.localeCompare(b.nome)).map((c, i) => `<tr><td>${i + 1}</td><td>${esc(c.nome)}</td><td>${esc(c.funcao)}</td><td>${esc(c.setor)}</td><td>${fmtD(c.inscricao)}</td></tr>`).join('')}</tbody></table>
     <p style="text-align:right">${esc(ed.cidade) || ''}${ed.cidade ? ', ' : ''}${dataLonga(ed.inscFim || hoje())}.</p><div class="ass"><div>Comissão eleitoral</div></div></div>`;
  } else if (tipo === 'cartazReu') {   // calendário das reuniões ordinárias, para afixar no quadro de avisos
    const cal = (po.calendario || []).filter(c => dataOk(c.data)).slice().sort((a, b) => a.data.localeCompare(b.data)), n = cal.length; if (!n) return toast('Monte o calendário das reuniões na etapa Posse.');
    nome = nomeArq('Cartaz_reunioes_CIPA', d);
    // horário e local iguais em todas vão para a faixa de baixo; quando mudam, saem em cada data
    const um = k => { const v = [...new Set(cal.map(c => String(c[k] || '').trim()))]; return v.length === 1 ? v[0] : null; }, hr = um('hora'), lo = um('local'), cada = hr === null || lo === null;
    const col = n <= 4 ? 2 : n <= 12 ? 3 : 4, lin = Math.ceil(n / col), alt = Math.min(n <= 4 ? 70 : 48, Math.floor((178 - (lin - 1) * 5) / lin)), larg = Math.floor((178 - (col - 1) * 5) / col), dia = Math.max(20, Math.min(54, alt * (cada ? .82 : 1.05))), anos = [...new Set(cal.map(c => c.data.slice(0, 4)))];
    html = `<div class="cartaz cr"><style>
      .cartaz{width:194mm;height:279mm;font-family:"Public Sans",Arial,sans-serif;color:#16241e;background:#fff;display:flex;flex-direction:column;padding:6mm 8mm 0;overflow:hidden;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .cartaz *{box-sizing:border-box}.cartaz .ct{display:flex;align-items:flex-end;justify-content:space-between;gap:8mm;border-bottom:.6mm solid #007f68;padding-bottom:3mm;font-size:11pt;line-height:1.3;color:#4f5d57}.cartaz .ct b{font-size:15pt;font-weight:600;color:#16241e}.cartaz .ct span{white-space:nowrap}
      .cartaz h1{margin:9mm 0 0;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:40pt;line-height:1.1;color:#1f4d3a}.cartaz .sb{font-size:14pt;color:#4f5d57;margin-top:1mm}
      .cartaz .cg{flex:1;display:flex;flex-wrap:wrap;justify-content:flex-start;align-content:center;gap:5mm}
      .cartaz .dt{width:${larg}mm;height:${alt}mm;background:#eef5f2;border-radius:4mm;text-align:center;display:flex;flex-direction:column;justify-content:center}
      .cartaz .dt span{display:block;font-size:${col === 4 ? 11 : 13}pt;font-weight:600;color:#007f68;line-height:1.2}.cartaz .dt b{display:block;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:${dia.toFixed(0)}pt;line-height:1.08;margin-bottom:1.2mm;color:#1f4d3a}.cartaz .dt small{display:block;font-size:${col === 4 ? 10 : 11.5}pt;color:#4f5d57;line-height:1.3}
      .cartaz .cf{background:#1f4d3a;color:#fff;border-radius:6mm;padding:7mm 10mm;display:flex;gap:10mm}.cartaz .cf>div{flex:1}.cartaz .cf>div+div{border-left:.4mm solid #4d7565;padding-left:10mm}
      .cartaz .cf small{display:block;font-size:11pt;color:#cfe3da;margin-bottom:1mm}.cartaz .cf b{display:block;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:${String(lo || '').length > 22 ? 17 : 26}pt;line-height:1.15}
      .cartaz .fim{display:flex;align-items:center;justify-content:space-between;gap:8mm;font-size:11pt;color:#4f5d57;padding:4mm 0 0}.cartaz .fim img{height:6.4mm}</style>
     <div class="ct"><b>${razao}</b><span>${esc(rotG(d))}</span></div>
     <h1>Reuniões da CIPA</h1><div class="sb">Calendário das reuniões ordinárias de ${anos[0]}${anos.length > 1 ? ' e ' + anos[anos.length - 1] : ''}</div>
     <div class="cg">${cal.map(c => { const [y, m, dd] = c.data.split('-').map(Number), mes = MESES_EXT[m - 1]; return `<div class="dt"><span>${mes[0].toUpperCase() + mes.slice(1)}${anos.length > 1 ? ' ' + y : ''}</span><b>${String(dd).padStart(2, '0')}</b><small>${diaSem(c.data)}${hr === null && c.hora ? ', ' + esc(c.hora) : ''}</small>${lo === null && c.local ? `<small>${esc(c.local)}</small>` : ''}</div>`; }).join('')}</div>
     ${hr === null && lo === null ? '' : `<div class="cf">${hr === null ? '' : `<div><small>Horário</small><b>${esc(hr) || 'A definir'}</b></div>`}${lo === null ? '' : `<div><small>Local</small><b>${esc(lo) || 'A definir'}</b></div>`}</div>`}
     <div class="fim">Viu uma situação de risco ou tem uma sugestão? Fale com um membro da CIPA.<img src="img/logo-doc.png"></div></div>`;
  } else if (tipo === 'cartaz') {
    nome = nomeArq('Cartaz_candidatos_CIPA', d);
    const cs = d.candidatos.slice().sort((a, b) => (a.apelido || a.nome).localeCompare(b.apelido || b.nome)), n = cs.length || 1, lv = ed.locais.filter(x => x.local);
    // escolhe quantas colunas deixam as fotos maiores (área útil de 178 x 164 mm); a legenda acompanha o tamanho da foto
    const altPe = lv.length > 1 ? 8 * (lv.length - 1) : 0, op = [];
    for (let c = 1; c <= 7; c++) { const lin = Math.ceil(n / c), lg = (178 - (c - 1) * 7) / c, alt = (164 - altPe - (lin - 1) * 6) / lin; op.push({ c, t: Math.min(82, lg, alt - (lg > 70 ? 23 : lg > 48 ? 20 : lg > 28 ? 17 : 21)) }); }
    const mx = Math.max(...op.map(x => x.t)), esc0 = n <= 3 ? op.find(x => x.t === mx) : op.find(x => x.t >= mx * .75);   // entre tamanhos parecidos, menos colunas: o nome fica maior
    const col = esc0.c; let tam = Math.max(10, esc0.t);
    tam = Math.floor(tam); const larg = Math.floor((178 - (col - 1) * 7) / col), fn = larg > 70 ? 21 : larg > 48 ? 16 : larg > 36 ? 12.5 : larg > 28 ? 10.5 : 9, fc = larg > 70 ? 14 : larg > 48 ? 11.5 : larg > 36 ? 9.5 : larg > 28 ? 8 : 7.5;
    const hr = x => x.ini && x.fim ? `das ${esc(x.ini)} às ${esc(x.fim)}` : 'horário a definir', [ano, mes, dia] = (ed.eleicaoData || '').split('-').map(Number);
    html = `<div class="cartaz"><style>
      .cartaz{width:194mm;height:279mm;font-family:"Public Sans",Arial,sans-serif;color:#16241e;background:#fff;display:flex;flex-direction:column;padding:6mm 8mm 0;overflow:hidden;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .cartaz *{box-sizing:border-box}.cartaz .ct{display:flex;align-items:flex-end;justify-content:space-between;gap:8mm;border-bottom:.6mm solid #007f68;padding-bottom:3mm;font-size:11pt;line-height:1.3;color:#4f5d57}.cartaz .ct b{font-size:15pt;font-weight:600;color:#16241e}.cartaz .ct span{white-space:nowrap}
      .cartaz h1{margin:11mm 0 0;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:35pt;line-height:1.1;white-space:nowrap;color:#1f4d3a}
      .cartaz .cg{flex:1;display:flex;flex-wrap:wrap;justify-content:center;align-content:center;gap:6mm 7mm;padding:4mm 0}
      .cartaz .cc{width:${larg}mm;text-align:center}.cartaz .cc img,.cartaz .cc .sem{width:${tam}mm;height:${tam}mm;border-radius:${Math.max(3, Math.round(tam / 12))}mm;display:block;margin:0 auto ${larg > 48 ? 3.5 : 2.5}mm}
      .cartaz .cc .sem{background:#eaf3ef;color:#007f68;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:${(tam * .42).toFixed(1)}mm;line-height:${tam}mm}
      .cartaz .cc b{display:block;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:${fn}pt;line-height:1.15;color:#16241e}.cartaz .cc span{display:block;margin-top:1mm;font-size:${fc}pt;font-weight:600;line-height:1.25;color:#007f68}
      .cartaz .cf{background:#1f4d3a;color:#fff;border-radius:6mm;padding:8mm 10mm;display:flex;gap:10mm}.cartaz .cf>div{flex:1}.cartaz .cf>div+div{border-left:.4mm solid #4d7565;padding-left:10mm}
      .cartaz .cf small{display:block;font-size:11pt;color:#cfe3da;margin-bottom:1mm}.cartaz .cf b{display:block;font-family:Kanit,Arial,sans-serif;font-weight:500;font-size:29pt;line-height:1.12}.cartaz .cf span{display:block;font-size:13pt;margin-top:1.5mm}
      .cartaz .cf .vl{margin-top:2.5mm}.cartaz .cf .vl b{font-size:16pt}.cartaz .cf .vl span{font-size:11.5pt;margin-top:0}
      .cartaz .fim{display:flex;align-items:center;justify-content:space-between;gap:8mm;font-size:11pt;color:#4f5d57;padding:4mm 0 0}.cartaz .fim img{height:6.4mm}</style>
     <div class="ct"><b>${razao}</b><span>${esc(rotG(d))}</span></div>
     <h1>Conheça os candidatos à CIPA</h1>
     <div class="cg">${cs.map(c => `<div class="cc">${c.foto && c.foto.src ? `<img src="${c.foto.src}">` : `<div class="sem">${esc((c.apelido || c.nome)[0] || '?')}</div>`}<b>${esc(c.apelido || c.nome)}</b>${c.funcao ? `<span>${esc(c.funcao)}</span>` : ''}</div>`).join('')}</div>
     <div class="cf"><div><small>Dia da votação</small>${dia ? `<b>${dia} de ${MESES_EXT[mes - 1]}</b><span>${diaSem(ed.eleicaoData)}, ${ano}</span>` : '<b>A definir</b>'}</div>
      <div><small>${lv.length > 1 ? 'Locais de votação' : 'Local de votação'}</small>${!lv.length ? '<b>A definir</b>' : lv.length === 1 ? `<b>${esc(lv[0].local)}</b><span>${hr(lv[0])}</span>` : lv.map(x => `<div class="vl"><b>${esc(x.local)}</b><span>${hr(x)}</span></div>`).join('')}</div></div>
     <div class="fim">Seu voto é secreto. Participe!<img src="img/logo-doc.png"></div></div>`;
  } else if (tipo === 'votantes') {
    nome = nomeArq('Lista_de_votacao_CIPA', d);
    const vs = totaisUrnas(urnasDe(d.id)).votantes.slice().sort((a, b) => a.nome.localeCompare(b.nome));
    html = `<div class="cdoc">${CSS_DOC}${cabLogo()}<h1>LISTA DE VOTAÇÃO<br><span style="font-size:11pt;font-weight:normal">Eleição da ${esc(elG(d))} · ${fmtD(ed.eleicaoData)} · votação eletrônica</span></h1>
     <table><thead><tr><th style="width:8%">Nº</th><th>Nome do eleitor</th><th style="width:40%">Assinatura</th></tr></thead><tbody>${vs.map((v, i) => `<tr><td>${i + 1}</td><td>${esc(v.nome)}</td><td style="height:26px"></td></tr>`).join('')}</tbody></table>
     <p>Total de votantes: <b>${vs.length}</b>${d.empregados ? ` de ${d.empregados} empregados` : ''}.</p></div>`;
  } else if (tipo === 'ataEleicao') {
    nome = nomeArq('Ata_de_eleicao_CIPA', d);
    const lE = ed.locais.map(x => esc(x.local)).filter(Boolean), locE = !lE.length ? (el.local ? 'no local ' + esc(el.local) : '') : lE.length === 1 ? 'no local ' + lE[0] : 'nos locais ' + lE.slice(0, -1).join(', ') + ' e ' + lE[lE.length - 1];   // o local vem do edital
    const ef = r.efetivos.map((id, i) => [nomeCand(d, id), `${i + 1}º Efetivo`]), su = r.suplentes.map((id, i) => [nomeCand(d, id), `${i + 1}º Suplente`]);
    const naoEl = r.votos.filter(x => !r.efetivos.includes(x.id) && !r.suplentes.includes(x.id) && x.votos > 0);
    html = `<div class="cdoc">${CSS_DOC}${cabLogo()}<h1>ATA DE ELEIÇÃO DA CIPA<br><span style="font-size:11pt;font-weight:normal">${esc(rotG(d))}</span></h1>
     <p>Às ${horaH(el.hIni)} do dia ${dataExtenso(ed.eleicaoData || r.em.slice(0, 10))}, ${locE ? locE + ', ' : ''}na empresa ${razao}${el.presentes ? ', com a presença de ' + esc(el.presentes) : ''}, junto com a comissão eleitoral, instalou-se a mesa de apuração dos votos da eleição realizada por meio de votação eletrônica. ${el.mesaPres ? 'O(A) Presidente da mesa, ' + esc(el.mesaPres) + ', iniciou os trabalhos.' : ''} Foram apurados ${extenso(r.total)} votos (${r.total}), sendo ${extenso(r.brancos)} em branco, considerando o efetivo de ${extenso(r.empregados)} empregados (${r.empregados}), o que corresponde a uma participação de ${r.pct.toFixed(1).replace('.', ',')}%. ${el.ocorrencias ? 'Ocorrências: ' + esc(el.ocorrencias) + '.' : 'Durante a votação não se verificou nenhuma ocorrência anormal.'} Ficando os votos válidos distribuídos conforme o quadro abaixo:</p>
     <table><thead><tr><th>Nome dos candidatos</th><th style="width:22%">Nº de votos</th></tr></thead><tbody>${r.votos.map(x => `<tr><td>${esc(nomeCand(d, x.id)).toUpperCase()}</td><td>${String(x.votos).padStart(2, '0')}</td></tr>`).join('')}
      <tr><td>VOTOS EM BRANCO</td><td>${String(r.brancos).padStart(2, '0')}</td></tr><tr><th>Total de votos apurados</th><th>${String(r.total).padStart(2, '0')}</th></tr></tbody></table>
     <p>Em seguida, o(a) Presidente da mesa, verificando o Quadro I – "Dimensionamento da CIPA" da NR-5, informou aos presentes que esta CIPA terá como representantes dos empregados:</p>
     <table class="pq"><thead><tr><th>Nome</th><th style="width:20%">(Efetivos)</th><th style="width:32%">Assinatura</th></tr></thead><tbody>${ef.map(([n, t]) => `<tr><td>${esc(n).toUpperCase()}</td><td>${t}</td><td style="height:30px"></td></tr>`).join('')}
      ${su.length ? `<tr><th>Nome</th><th>(Suplentes)</th><th>Assinatura</th></tr>${su.map(([n, t]) => `<tr><td>${esc(n).toUpperCase()}</td><td>${t}</td><td style="height:30px"></td></tr>`).join('')}` : ''}</tbody></table>
     ${naoEl.length ? `<p>Candidatos votados e não eleitos, em ordem decrescente de votos: ${naoEl.map(x => esc(nomeCand(d, x.id)) + ' (' + x.votos + ')').join('; ')}.</p>` : ''}
     ${r.empates ? '<p>Havendo empate, assumiu o candidato com maior tempo de serviço no estabelecimento.</p>' : ''}
     <p>Às ${horaH(el.hFim)}, o(a) Presidente declarou encerrado o processo eleitoral e, para constar, solicitou à secretária lavrar a presente ata, assinada pelos membros da mesa e pelos candidatos presentes.</p>
     <div class="ass pq">${linhaAss(el.mesaSec, 'Secretária(o)')}${linhaAss(el.mesaPres, 'Presidente da comissão eleitoral')}</div></div>`;
  } else if (tipo === 'ataPosse') {
    nome = nomeArq('Ata_de_posse_CIPA', d);
    const emp = po.empregador.filter(x => x.nome), linhas = (arr, t) => arr.map(n => `<tr><td>${esc(n).toUpperCase()}</td><td>(${t})</td><td></td></tr>`).join('');
    const cal = (po.calendario || []).filter(c => c.data), igual = k => cal.length && cal.every(c => (c[k] || '') === (cal[0][k] || '')), hI = igual('hora'), lI = igual('local');
    const comum = [hI && cal[0].hora ? 'às ' + esc(cal[0].hora) : '', lI && cal[0].local ? 'no local ' + esc(cal[0].local) : ''].filter(Boolean).join(', '), cel = (c, i) => `<td style="width:25%"><b>${i + 1}ª</b> · ${fmtD(c.data)}${[hI ? '' : c.hora, lI ? '' : c.local].filter(Boolean).length ? `<br><span style="font-size:8.5pt">${esc([hI ? '' : c.hora, lI ? '' : c.local].filter(Boolean).join(' · '))}</span>` : ''}</td>`;
    const grade = []; for (let i = 0; i < cal.length; i += 4) grade.push(`<tr>${[0, 1, 2, 3].map(j => cal[i + j] ? cel(cal[i + j], i + j) : '<td style="width:25%"></td>').join('')}</tr>`);
    html = `<div class="cdoc posse">${CSS_DOC}<style>
      .posse.ap1,.posse.ap2{font-size:9.5pt;line-height:1.36}.posse.ap1 p,.posse.ap2 p{margin-bottom:6px}.posse.ap1 h1,.posse.ap2 h1{font-size:12.5pt;margin:2px 0 10px}.posse.ap1 .ch,.posse.ap2 .ch{margin-bottom:10px}.posse.ap1 table,.posse.ap2 table{margin:4px 0 8px;font-size:9pt}.posse.ap1 th,.posse.ap1 td,.posse.ap2 th,.posse.ap2 td{padding:3px 7px}
      .posse .ls td{height:30px}.posse.ap1 .ls td{height:27px}.posse.ap2 .ls td{height:26px}.posse.ap2 .reps{display:flex;gap:12px}.posse.ap2 .reps>div{flex:1}
      .posse .ass{flex-wrap:nowrap;gap:22px}.posse .ass div{flex:1 1 0}.posse.ap1 .ass,.posse.ap2 .ass{margin-top:40px}</style>${cabLogo()}<h1>ATA DE POSSE DA COMISSÃO INTERNA DE PREVENÇÃO DE ACIDENTES E DE ASSÉDIO – CIPA<br><span style="font-size:11pt;font-weight:normal">${esc(rotG(d))}</span></h1>
     <p>Às ${horaH(po.hora)} do dia ${dataExtenso(po.data)}, ${po.local ? 'na ' + esc(po.local) + ' ' : ''}da empresa ${razao}${po.presentes ? ', com a presença de ' + esc(po.presentes) : ''}, para empossar a nova comissão da CIPA desta empresa, conforme o estabelecido pela Norma Regulamentadora NR-5, ${po.repLegal ? 'o(a) Sr.(a) ' + esc(po.repLegal) + ', representante legal da empresa e presidente da sessão,' : 'o representante legal da empresa e presidente da sessão'} declarou abertos os trabalhos, lembrando a todos dos objetivos, quais sejam: posse dos componentes da CIPA. Continuando, declarou instalada a comissão e empossados os</p>
     <div class="reps"><div><p><b>Representantes dos empregados:</b></p><table class="pq ls"><thead><tr><th>Nome</th><th style="width:18%"></th><th style="width:34%">Assinatura</th></tr></thead><tbody>${linhas(r.efetivos.map(id => nomeCand(d, id)), 'Efetivo')}${linhas(r.suplentes.map(id => nomeCand(d, id)), 'Suplente')}</tbody></table>
</div><div><p>Da mesma forma, declarou empossados os <b>Representantes do empregador:</b></p><table class="pq ls"><thead><tr><th>Nome</th><th style="width:18%"></th><th style="width:34%">Assinatura</th></tr></thead><tbody>${linhas(emp.filter(x => x.tipo === 'Efetivo').map(x => x.nome), 'Efetivo')}${linhas(emp.filter(x => x.tipo === 'Suplente').map(x => x.nome), 'Suplente')}</tbody></table></div></div>
     <p>A seguir, foi designado para Presidente da CIPA o(a) Sr.(a) ${esc(po.presidente) || '________'}. Os representantes dos empregados escolheram, entre os titulares, o(a) Sr.(a) ${esc(po.vice) || '________'} para Vice-Presidente. Os representantes do empregador e dos empregados, em comum acordo, escolheram ${esc(po.secretario) || '________'} para Secretário(a) da CIPA. Em seguida, foi proposto e aprovado o calendário de reuniões ordinárias${comum ? ', ' + comum : ''}, nas seguintes datas:</p>
     <table class="pq"><tbody>${grade.join('') || '<tr><td>&nbsp;</td></tr>'}</tbody></table>
     <p>Nada mais havendo a tratar, o(a) Presidente da sessão deu por encerrada a reunião, lembrando a todos que o período de gestão da CIPA ora instalada será de 01 (um) ano a contar da presente data. Para constar, lavrou-se a presente ata que, lida e aprovada, vai assinada por mim, Secretário(a), e por todos os representantes eleitos e designados, inclusive os suplentes.</p>
     <div class="ass pq">${linhaAss(po.vice, 'Vice-Presidente da CIPA')}${linhaAss(po.presidente, 'Presidente da CIPA')}${linhaAss(po.secretario, 'Secretário(a)')}</div></div>`;
  } else if (tipo === 'ataReuniao') {
    const x = extra; nome = nomeArq('Ata_reuniao_CIPA_' + (x.data || ''), d);
    const ms = membrosCipa(d), PR = { P: 'Presente', F: 'Falta', J: 'Falta justificada' };
    const lin = (t, ini = '') => (String(t || '').trim() || '—').split('\n').map((l, i) => `<div class="pq">${i ? '' : ini}${esc(l) || '&nbsp;'}</div>`).join('');   // cada parágrafo inteiro na mesma página
    html = `<div class="cdoc">${CSS_DOC}${cabLogo()}<h1>ATA DE REUNIÃO ${x.reuTipo === 'Extraordinária' ? 'EXTRAORDINÁRIA' : 'ORDINÁRIA'} DA CIPA<br><span style="font-size:11pt;font-weight:normal">${esc(rotG(d))}</span></h1>
     <p>No dia ${dataExtenso(x.data)}, às ${horaH(x.hIni)}, ${x.local ? 'na ' + esc(x.local) + ', ' : ''}reuniram-se os membros da CIPA da empresa ${razao}, sob a presidência de ${esc(po.presidente) || '________'}${x.convidados ? ', com a participação de ' + esc(x.convidados) : ''}, para tratar da seguinte pauta:</p>
     <div style="margin:0 0 10px 20px">${lin(x.pauta)}</div>
     <div style="margin:0 0 10px;text-align:justify">${lin(x.discussao, '<b>Assuntos tratados:</b> ')}</div>
     ${(x.deliberacoes || []).filter(a => a.acao).length ? `<p><b>Deliberações:</b></p><table><thead><tr><th>Ação</th><th>Responsável</th><th>Prazo</th></tr></thead><tbody>${x.deliberacoes.filter(a => a.acao).map(a => `<tr><td>${esc(a.acao)}</td><td>${esc(a.resp)}</td><td>${fmtD(a.prazo)}</td></tr>`).join('')}</tbody></table>` : ''}
     <p>Nada mais havendo a tratar, a reunião foi encerrada às ${horaH(x.hFim)}, e eu, ${esc(po.secretario) || 'Secretário(a)'}, lavrei a presente ata, que vai assinada pelos presentes.</p>
     <div class="pq" style="padding-bottom:75px;margin-bottom:-75px"><p style="margin:14px 0 6px"><b>Lista de presença</b></p></div>
     <table><thead><tr><th>Nome</th><th>Representação</th><th>Situação</th><th style="width:32%">Assinatura</th></tr></thead><tbody>${ms.map(m => `<tr><td>${esc(m.nome)}</td><td>${repMembro(m)}</td><td>${PR[(x.presenca || {})[m.nome]] || ''}</td><td style="height:30px"></td></tr>`).join('')}</tbody></table></div>`;
  } else if (tipo === 'presTreino') {
    const tr = d.treino; nome = nomeArq('Presenca_treinamento_CIPA', d);
    const ins = instrPorNome(tr.instrutor);
    html = htmlLista({ tema: `Treinamento para membros da ${elG(d)}`, emp: S.empresaId, local: tr.local, instrutor: txtInstr(tr.instrutor, ins), rt: respTec('cipa'), data: tr.ini, dataFim: tr.fim && tr.fim !== tr.ini ? tr.fim : '', carga: tr.carga,
      ps: membrosCipa(d), conteudo: `<div style="text-align:justify">${esc(tr.conteudo).replace(/\n/g, '<br>')}</div>` });
  } else if (tipo === 'certificados') return certCipa(d);
  if (html && !sigs && assina.length) return assDocCipa(tipo, assina, html).then(s => docCipa(tipo, extra, s));
  if (html) pdfHtml(html, nome, pais, tipo === 'ataPosse' ? ['ap1', 'ap2'] : tipo === 'ataEleicao' ? ['ae1', 'ae2'] : null);
}
/* quem assina o comunicado. A imagem dele é a que ele cadastrou em Minha assinatura: o servidor a entrega à equipe só para este documento (assinaturaComunicado) e registra cada uso */
const ASSINA_ESTAB = 'Romel Dias', CARGO_ESTAB = 'Técnico de Segurança do Trabalho';
const ehAssinaEstab = n => { const p = t => norm(String(t || '')).trim().split(/\s+/), a = p(n), b = p(ASSINA_ESTAB); return a[0] === b[0] && a[a.length - 1] === b[b.length - 1]; };
async function buscaAssEstab() {
  if (S.assSrc && ehAssinaEstab(S.user.nome)) return S.assSrc;
  if (!navigator.onLine) return '';
  try { const b = await call('Buscando assinatura…', 'assinaturaComunicado', S.token, { empresa: S.empresaId }); return b ? 'data:image/png;base64,' + b : ''; } catch (e) { return ''; }
}
/* Comunicado à empresa cliente: quem tem estabilidade, até quando e a base legal */
function comunicadoEstab(d) {
  const { eleitos, inscritos } = estaveisCipa(S.empresaId), e = empresa(S.empresaId) || {}, razao = esc(e.razao || nomeEmp(e));
  if (!eleitos.length && !inscritos.length) return toast('Nenhum empregado com garantia de emprego nesta empresa.');
  dialogo(`<h3 style="margin-top:0">Comunicado de garantia de emprego</h3><p class="hint">${eleitos.length} eleito(s)${inscritos.length ? ` e ${inscritos.length} candidato(s) inscrito(s)` : ''} de ${esc(nomeEmp(e))}. Confira os dados do documento:</p>
   <div class="in2"><div class="f"><label>Aos cuidados de</label><input id="eAc" value="Recursos Humanos / Departamento Pessoal"></div>
   <div class="f"><label>Cidade</label><input id="eCi" value="${esc((d && d.edital.cidade) || e.cidade)}"></div><div class="f"><label>Data</label><input type="date" id="eDt" value="${hoje()}"></div>
   <div class="f"><label>Assinado por</label><input id="eAs" value="${ASSINA_ESTAB}"></div><div class="f"><label>Cargo</label><input id="eCg" value="${CARGO_ESTAB}"></div></div><p class="hint">O documento já sai com a assinatura de ${ASSINA_ESTAB}. Se você trocar o nome, o espaço fica em branco para assinar.</p>
   <div class="dlgbar"><button id="eF">Cancelar</button><button class="pri" id="eG">Gerar PDF</button></div>`, fim => {
    $('#eF').onclick = () => fim();
    $('#eG').onclick = async () => {
      const asB = $('#eAs').value.trim(), dele = ehAssinaEstab(asB), v = k => esc($('#' + k).value.trim()), ac = v('eAc'), ci = v('eCi'), dt = $('#eDt').value, as = v('eAs'), cg = v('eCg'); fim();
      const sig = dele ? await buscaAssEstab() : '';
      const sub = t => `<p style="margin:14px 0 6px"><b>${t}</b></p>`, li = a => `<table style="border:0;margin:0">${a.map(t => `<tr><td style="border:0;padding:0 6px 6px 0;width:14px;vertical-align:top">•</td><td style="border:0;padding:0 0 6px;text-align:justify">${t}</td></tr>`).join('')}</table>`;
      let n = 0; const num = t => sub(`${++n}. ${t}`);
      const ok = await pdfHtml(`<div class="cdoc" style="font-size:10pt;line-height:1.42">${CSS_DOC}${cabLogo()}<p style="text-align:right">${ci ? ci + ', ' : ''}${dataLonga(dt)}.</p>
       <h1>COMUNICADO DE GARANTIA DE EMPREGO<br><span style="font-size:11pt;font-weight:normal">Comissão Interna de Prevenção de Acidentes e de Assédio – CIPA</span></h1>
       <p>À <b>${razao}</b>${ac ? '<br>A/C: ' + ac : ''}</p>
       <p>Relacionamos abaixo os empregados dessa empresa que têm garantia provisória de emprego por participarem da Comissão Interna de Prevenção de Acidentes e de Assédio – CIPA, para que essa condição seja observada antes de qualquer decisão de desligamento ou transferência.</p>
       ${eleitos.length ? `${num('Empregados eleitos')}<table><thead><tr><th>Nome</th><th>Condição</th><th>Início da garantia</th><th>Fim do mandato</th><th>Garantia até</th></tr></thead><tbody>${eleitos.map(x => `<tr><td><b>${esc(x.nome)}</b>${x.funcao ? '<br>' + esc(x.funcao) : ''}</td><td>${esc(x.cond)}<br>${esc(rotG(x))}</td><td>${fmtD(x.ini) || 'Registro da candidatura'}</td><td>${fmtD(x.fim) || 'A definir na posse'}</td><td><b>${x.ate ? fmtD(x.ate) : '1 ano após o fim do mandato'}</b></td></tr>`).join('')}</tbody></table>` : ''}
       ${inscritos.length ? `${num('Candidatos inscritos em eleição ainda não apurada')}<table><thead><tr><th>Nome</th><th>Gestão</th><th>Inscrição</th><th>Garantia</th></tr></thead><tbody>${inscritos.map(x => `<tr><td><b>${esc(x.nome)}</b>${x.funcao ? '<br>' + esc(x.funcao) : ''}</td><td>${x.primeira ? 'Primeira CIPA' : esc(x.gestao)}</td><td>${fmtD(x.ini) || '—'}</td><td>Até a eleição${x.eleicao ? ', prevista para ' + fmtD(x.eleicao) : ''}</td></tr>`).join('')}</tbody></table>
        <p>Os candidatos que forem eleitos, efetivos ou suplentes, passam a ter a garantia até um ano após o fim do mandato. Um novo comunicado será enviado depois da apuração.</p>` : ''}
       <div class="pq">${num('Amparo legal')}${li([
        '<b>Constituição Federal, ADCT, art. 10, inciso II, alínea “a”</b>: proíbe a dispensa arbitrária ou sem justa causa do empregado eleito para cargo de direção da CIPA, desde o registro da candidatura até um ano após o final do mandato.',
        '<b>CLT, art. 165</b>: os titulares da representação dos empregados não podem sofrer despedida arbitrária, isto é, a que não se funda em motivo disciplinar, técnico, econômico ou financeiro. Em caso de despedida, cabe ao empregador comprovar o motivo na Justiça do Trabalho, sob pena de reintegração.',
        '<b>NR-5, item 5.4.12</b>: repete a proibição de dispensa, do registro da candidatura até um ano após o final do mandato. <b>Item 5.4.11</b>: veda alterar as atividades do eleito de modo que prejudique suas atribuições e transferi-lo para outro estabelecimento sem a sua concordância, salvo o previsto no art. 469, §§ 1º e 2º, da CLT.',
        ...(inscritos.length ? ['<b>NR-5, item 5.5.3, alínea “d”</b>: garante o emprego de todos os empregados inscritos até a eleição.'] : []),
        '<b>Súmula 339, item I, do TST</b> e <b>Súmula 676 do STF</b>: a garantia também alcança os suplentes eleitos.'])}</div>
       <div class="pq">${num('Orientações')}${li([
        'Consulte o jurídico antes de dispensar qualquer empregado desta relação, inclusive quando houver alegação de justa causa, que precisa ser comprovada.',
        'A garantia não se estende aos representantes indicados pelo empregador nem, depois da eleição, aos candidatos não eleitos.',
        'O término normal de contrato por prazo determinado não caracteriza dispensa arbitrária (NR-5, item 5.4.12.1). Também não há despedida arbitrária na extinção do estabelecimento (Súmula 339, item II, do TST).'])}</div>
       <p style="font-size:9pt;color:#5d6b66">Este comunicado tem caráter informativo e não substitui a análise do jurídico da empresa em cada caso.</p>
       <div class="pq"><p>Atenciosamente,</p><div class="ass" style="margin-top:36px"><div>${dele ? sigImg(sig) : assImg(asB)}${as || '&nbsp;'}<br><b>${cg || 'Romseg – Segurança e Saúde do Trabalho'}</b>${cg ? '<br>Romseg – Segurança e Saúde do Trabalho' : ''}</div><div>Recebido pela empresa<br>Nome: ____________________ Data: ___/___/_____</div></div></div></div>`,
       nomeArq('Comunicado_garantia_de_emprego_CIPA', d && d.gestao ? d : eleitos[0] || inscritos[0]), false, ['co1', 'co2']);
      if (ok && dele && !sig) toast(`O PDF saiu sem a imagem da assinatura de ${ASSINA_ESTAB}. ${navigator.onLine ? 'Confira se o servidor está atualizado e se ele cadastrou a assinatura.' : 'Conecte-se à internet e gere de novo.'}`, 8000);
      if (ok && d && d === PROC && d.id && d.resultado && podeProc()) { d.estab = { em: hoje(), por: S.user.nome }; SUJO = true; if (await salvaProc(true) && $('#cpF')) renderProc(); }
    };
  });
}
/* alertas da CIPA para o mural (todas as empresas) */
function alertasCipa() {
  const h = hoje(), lim = addDias(h, 15), out = [];
  const ps = S.registros.filter(r => r.modulo === 'cipa' && !r.excluido && (r.dados.tipo || 'processo') === 'processo' && empresa(r.empresa));
  ps.forEach(r => {
    const d = comMandato(r.dados, r.empresa), p = prazosCipa(d, r.empresa), ed = d.edital || {}, po = d.posse || {};
    if (!d.resultado) {
      const prox = [[p && p.edital, 'Publicar o edital', !editalOk(d)], [ed.eleicaoData || (p && p.eleicao), 'Eleição', true]].find(([dt, , pend]) => dt && pend && dt <= lim);
      if (editalOk(d) && !ed.sindicato) out.push({ emp: r.empresa, txt: 'Comunicar ao sindicato o início do processo eleitoral', atr: false });
      if (prox) out.push({ emp: r.empresa, txt: `${prox[1]} – ${fmtD(prox[0])}`, atr: prox[0] < h });
    } else if (po.calendario) {
      const reus = reunioesDe(r.id), sem = po.calendario.filter(c => c.data && c.data < h && !reus.some(x => x.dados.data === c.data && x.dados.ata));
      if (sem.length) out.push({ emp: r.empresa, txt: `${sem.length} reunião(ões) sem ata (última: ${fmtD(sem[sem.length - 1].data)})`, atr: true });
      if (po.data) { const fim = addDias(addMeses(po.data, 12), -1); if (addDias(fim, -DIAS_CIPA) <= h && !ps.some(x => x.empresa === r.empresa && x.id !== r.id && (x.dados.gestao || '') > (d.gestao || ''))) out.push({ emp: r.empresa, txt: `Mandato termina em ${fmtD(fim)} – iniciar novo processo eleitoral`, atr: addDias(fim, -60) < h }); }
    }
  });
  return out;
}

/* ===================== CONTROLE DE VALIDADES ===================== */
const DOCS_PADRAO = [
  ['PGR - Programa de Gerenciamento de Risco', 24], ['PCMSO - Programa de Controle Médico Ocupacional', 12],
  ['LTCAT - Laudo Técnico das Condições do Ambiente de Trabalho', 0], ['Laudo de Periculosidade', 12], ['Laudo de Insalubridade', 0],
  ['AET - Análise Ergonômica do Trabalho', 0], ['Laudo de Ruído Ambiental', 0], ['AVCB - Auto de Vistoria do Corpo de Bombeiros', 12],
  ['CIPA - Comissão Interna de Prevenção de Acidentes e Assédio', 12], ['Brigada de Incêndio', 12]
].map(d => ({ nome: d[0], meses: d[1] }));
const DIAS_AVISO = 60;   // com quantos dias de antecedência avisar que um documento vai vencer
const DIAS_CIPA = 90;    // a CIPA avisa antes: a eleição precisa ser convocada 60 dias antes do fim do mandato
const avisoDoc = nome => /^CIPA\b/i.test(String(nome || '').trim()) ? DIAS_CIPA : DIAS_AVISO;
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

const ehDocCipa = nome => /^CIPA\b/i.test(String(nome || '').trim());
/* posse mais nova da empresa, tirada do processo da CIPA. Renova a validade da CIPA no dia da posse: até lá vale o mandato em curso.
   Na empresa de teste vale na hora, para simular. */
function posseCipa(empId) {
  const p = S.registros.filter(r => r.empresa === empId && r.modulo === 'cipa' && !r.excluido && r.dados.tipo === 'processo' && r.dados.resultado && dataOk((r.dados.posse || {}).data) && !(ehPrev(r.dados, 'posse.data') && !(r.dados.posse.presidente && r.dados.posse.vice))).sort((a, b) => b.dados.posse.data.localeCompare(a.dados.posse.data))
    .map(r => ({ id: r.id, gestao: r.dados.gestao, data: r.dados.posse.data, fim: addDias(addMeses(r.dados.posse.data, 12), -1) }));
  const vale = x => x.data <= hoje() || ehTeste(empId); return { vale: p.find(vale), futura: p.find(x => !vale(x)) };
}
/* Situação de cada documento de uma empresa (vale o registro de emissão mais recente; na CIPA, também a posse) */
function validadesDe(empId) {
  const ult = {};
  S.registros.forEach(r => {
    if (r.empresa !== empId || r.modulo !== 'validade' || r.excluido) return;
    const k = r.dados.doc, o = ult[k];
    if (!o || (r.dados.emissao || '') > (o.dados.emissao || '') || ((r.dados.emissao || '') === (o.dados.emissao || '') && r.criado > o.criado)) ult[k] = r;
  });
  const nomes = DOCS().map(d => d.nome); Object.keys(ult).forEach(k => { if (!nomes.includes(k)) nomes.push(k); });
  const h = hoje();
  return nomes.map(nome => {
    const doc = DOCS().find(d => d.nome === nome) || { nome, meses: 0 }, r = ult[nome], pc = ehDocCipa(nome) ? posseCipa(empId) : {}, nova = x => x && (!r || (r.dados.emissao || '') < x.data) ? x : null, posse = nova(pc.vale), futura = nova(pc.futura);
    const d = posse ? { doc: nome, meses: doc.meses, emissao: posse.data, vencimento: posse.fim } : r ? r.dados : null;
    let st = 'sem', dias = null;
    if (d) {
      if (d.naoAplica) st = 'na';
      else if (!d.vencimento) st = 'indet';
      else { dias = difDias(h, d.vencimento); st = d.vencimento < h ? 'vencido' : d.vencimento <= addDias(h, avisoDoc(nome)) ? 'avencer' : 'ok'; }
    }
    return { doc, r, d, st, dias, empresa: empId, posse, futura };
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
  VIEW = validades; SUJO = false; modAt('validade');
  const v = validadesDe(S.empresaId);
  $('#view').innerHTML = topo('Controle de validades') + `
   <p class="hint" style="margin-top:-6px">${esc(nomeEmp(empresa(S.empresaId)))} · alerta a partir de ${DIAS_AVISO} dias antes do vencimento (CIPA: ${DIAS_CIPA} dias). Toque no documento para registrar uma emissão.</p>
   <div class="cards">${[['vencido', 'Vencidos', 'alert'], ['avencer', 'A vencer', 'alert'], ['ok', 'Em dia', ''], ['sem', 'Sem registro', '']].map(([k, l, c]) => { const n = v.filter(x => x.st === k).length; return `<div class="card ${n && c ? c : ''}"><b>${n}</b><span>${l}</span></div>`; }).join('')}</div>
   <div style="overflow:auto"><table class="list"><thead><tr><th>Documento</th><th>Emissão</th><th>Vencimento</th><th>Situação</th></tr></thead><tbody>
   ${v.map((x, i) => `<tr class="cl" data-i="${i}"><td><b>${esc(x.doc.nome)}</b><br><span class="hint">${x.doc.meses ? 'Validade: ' + x.doc.meses + ' meses' : 'Validade indeterminada'}${x.posse ? ` · pela posse da gestão ${esc(x.posse.gestao)}` : ''}${x.futura ? ` · nova posse em ${fmtD(x.futura.data)}, a data muda nesse dia` : ''}${x.r && !x.posse && (x.r.dados.anexos || []).length ? ` · <em class="i i-clipe"></em> ${x.r.dados.anexos.length === 1 ? '1 arquivo' : x.r.dados.anexos.length + ' arquivos'}` : ''}</span>${x.r && x.r._pendente ? ' <span class="tag s-na"><em class="i i-relogio"></em></span>' : ''}</td>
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
  // arquivos: qualquer pessoa da equipe acrescenta; só quem pode corrigir o registro retira. Os novos sobem ao salvar.
  let anx = (d.anexos || []).slice(), novos = [];
  const podeAnx = !ehCliente() && perm().lancar;
  const pode = ed ? podeEditar(ed) || (perm().trei === true && S.versaoServ >= 42) : perm().lancar, vp = ed ? null : (validadesDe(S.empresaId).find(x => x.doc.nome === nome) || {}).posse;
  $('#view').innerHTML = topo(doc.nome) + `${vp ? `<div class="aviso">Data atualizada pelo processo da CIPA: posse da gestão <b>${esc(vp.gestao)}</b> em <b>${fmtD(vp.data)}</b>, com mandato até <b>${fmtD(vp.fim)}</b>. Não é preciso registrar aqui.</div>` : ''}<form id="fV"><div class="sec"><h2>${ed ? 'Corrigir registro' : 'Registrar emissão'}</h2><div class="in">
   <div class="c12 hint">${esc(nomeEmp(empresa(S.empresaId)))} · ${doc.meses ? `Validade de ${doc.meses} meses: o vencimento é calculado pela data de emissão.` : 'Validade indeterminada.'}</div>
   <div class="f c4"><label>Data de emissão *</label><input type="date" name="emissao" value="${esc(d.emissao)}"></div>
   <div class="f c4"><label>Vencimento</label><input id="venc" readonly value="${esc(d.vencimento ? fmtD(d.vencimento) : '')}" placeholder="${doc.meses ? 'Informe a emissão' : 'Indeterminada'}"></div>
   <div class="f c4"><label>Responsável / elaborado por</label><input ${LS_RESP} name="responsavel" value="${esc(d.responsavel)}"></div>
   <div class="f c12"><label>Observações</label><textarea name="obs">${esc(d.obs != null ? d.obs : doc.meses ? '' : INDET)}</textarea></div>
   <div class="f c12"><div class="opts"><label><input type="checkbox" name="naoAplica" ${d.naoAplica ? 'checked' : ''}>Este documento não se aplica a esta empresa</label>${podeAnx ? '<label id="vL"><em class="i i-clipe"></em> Anexar documento ou imagem<input type="file" id="vF" accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png" multiple hidden></label>' : ''}</div><div id="vA" style="margin-top:8px"></div></div>
  </div></div>
  <div class="formbar">${ed && perm().excluir ? '<button type="button" class="dan" id="bDel">Excluir registro</button>' : ''}<div style="flex:1"></div><button type="button" id="bV">Voltar</button>${pode || podeAnx ? '<button class="pri">Salvar</button>' : ''}</div></form>
  ${hist.length ? `<div class="grp">Histórico</div><table class="list"><tbody>${hist.map(r => `<tr class="cl" data-id="${esc(r.id)}"><td>${r.dados.naoAplica ? 'Não se aplica' : 'Emissão ' + fmtD(r.dados.emissao)}${r.dados.vencimento ? ' · vence ' + fmtD(r.dados.vencimento) : ''}<br><span class="hint">${esc(r.criadoPor)}${r.atualizadoPor && r.atualizadoPor !== r.criadoPor ? ' · alterado por ' + esc(r.atualizadoPor) : ''}${r.dados.obs ? ' · ' + esc(r.dados.obs) : ''}</span>${(r.dados.anexos || []).map(a => `<br><button type="button" class="lnk" data-va="${esc(a.chave)}" data-nm="${esc(a.nome)}"><em class="i i-clipe"></em> ${esc(a.nome)}</button>`).join('')}</td><td style="text-align:right">${r.id === editId ? '<b>editando</b>' : '<em class="i i-lapis"></em>'}</td></tr>`).join('')}</tbody></table>` : ''}`;
  const f = $('#fV');
  const calc = () => { $('#venc').value = f.naoAplica.checked ? '' : doc.meses && f.emissao.value ? fmtD(addMeses(f.emissao.value, doc.meses)) : doc.meses ? '' : 'Indeterminada'; };
  calc(); f.oninput = () => { SUJO = true; calc(); };
  if (!pode) $$('#fV input:not([type=file]),#fV textarea').forEach(x => x.disabled = true);
  const abreAnx = () => $$('[data-va]').forEach(b => b.onclick = ev => { ev.stopPropagation(); verArquivo(b.dataset.va, b.dataset.nm); });
  const mostraAnx = () => {
    $('#vA').innerHTML = anx.map((a, i) => `<div class="tax" style="max-width:520px"><button type="button" class="lnk" data-va="${esc(a.chave)}" data-nm="${esc(a.nome)}"><em class="i i-doc"></em> ${esc(a.nome)}</button><span>${esc(a.por)} · ${fmtD(a.em)}</span>${pode ? `<button type="button" class="lnk dan" data-vr="${i}" aria-label="Retirar arquivo">✕</button>` : ''}</div>`).join('')
      + novos.map((a, i) => `<div class="tax" style="max-width:520px"><em class="i i-doc"></em> ${esc(a.name)}<span>Será enviado ao salvar</span><button type="button" class="lnk dan" data-vn="${i}" aria-label="Retirar arquivo">✕</button></div>`).join('');
    $$('[data-vr]').forEach(b => b.onclick = async () => { if (await confirma('Retirar este arquivo do registro? Ele continua no Drive.', 'Retirar')) { anx.splice(+b.dataset.vr, 1); SUJO = true; mostraAnx(); } });
    $$('[data-vn]').forEach(b => b.onclick = () => { novos.splice(+b.dataset.vn, 1); mostraAnx(); });
    abreAnx();
  };
  mostraAnx();
  if ($('#vF')) $('#vF').onchange = e => {
    const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
    if (!navigator.onLine) return toast('Para anexar arquivos é preciso estar conectado.', 5000);
    if (S.versaoServ && S.versaoServ < 22) return toast('Para anexar aqui, atualize antes o servidor (Código.gs, versão 22).', 6000);
    if (fs.some(x => !/\.(pdf|docx?|xlsx?|jpe?g|png)$/i.test(x.name))) return toast('Use PDF, Word, Excel, JPG ou PNG.', 5000);
    if (fs.some(x => x.size > 10e6)) return toast('Cada arquivo precisa ter até 10 MB.', 5000);
    novos = novos.concat(fs); SUJO = true; mostraAnx();
  };
  // envia os escolhidos; se um falhar, os que já subiram ficam na lista e a tela continua aberta
  const enviaAnx = async () => {
    while (novos.length) {
      if (!navigator.onLine) { toast('Sem internet para enviar o arquivo. Tente de novo ou retire o arquivo para salvar.', 6000); return false; }
      let x; try { x = await call('Enviando arquivo…', 'anexar', S.token, { validade: S.empresaId, nome: novos[0].name, b64: await lerB64(novos[0]) }); } catch (e) { mostraAnx(); return false; }
      anx.push({ chave: x.chave, nome: x.nome, por: S.user.nome, em: hoje() }); novos.shift(); mostraAnx();
    }
    return true;
  };
  // só acrescenta os arquivos ao registro que já existe
  const soAnexa = async reg => { const tinha = (reg.dados.anexos || []).map(a => a.chave); if (!(await enviaAnx())) return; const n = S.registros.find(x => x.id === reg.id) || reg, dd = JSON.parse(JSON.stringify(n.dados));
    dd.anexos = (dd.anexos || []).concat(anx.filter(a => !tinha.includes(a.chave))); await salvarRegistro('validade', n.id, n.data, dd); SUJO = false; toast('Arquivo anexado'); validades(); };
  ligaVolta(validades); $('#bV').onclick = () => sairTela(validades);
  $$('tr[data-id]').forEach(tr => tr.onclick = () => sairTela(() => validadeForm(nome, tr.dataset.id)));
  f.onsubmit = async e => {
    e.preventDefault();
    if (!pode) return novos.length || anx.length > (d.anexos || []).length ? soAnexa(ed) : toast('Escolha o arquivo para anexar.');
    const na = f.naoAplica.checked, temArq = novos.length || anx.length; let em = f.emissao.value, fimP = '';
    if (!ed && !na && !em && temArq) {   // só o arquivo, sem data: vai para o registro que está valendo
      if (vp) { em = vp.data; fimP = vp.fim; }
      else if (hist[0]) { const h0 = hist[0]; if (await confirma(`Você não informou uma nova data de emissão. Anexar ao registro atual (${h0.dados.naoAplica ? 'não se aplica' : 'emissão de ' + fmtD(h0.dados.emissao)})?`, 'Anexar')) return soAnexa(h0); return; }
    }
    if (!na && !/^\d{4}-\d{2}-\d{2}$/.test(em)) return toast('Informe a data de emissão.');
    const dados = { doc: doc.nome, meses: doc.meses, emissao: na ? '' : em, vencimento: fimP || (!na && doc.meses ? addMeses(em, doc.meses) : ''), responsavel: f.responsavel.value.trim(), obs: f.obs.value.trim(), naoAplica: na };
    if (!(await enviaAnx())) return;
    if (anx.length) dados.anexos = anx;
    await salvarRegistro('validade', ed && ed.id, em || hoje(), dados);
    SUJO = false; toast('Validade registrada'); validades();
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
      toast('Lista de documentos salva'); mural();
    };
  };
  draw();
}

/* ===================== TREINAMENTOS =====================
   Um só módulo ("treinamento") com quatro tipos de registro (dados.k):
   turma = da proposta aprovada ao certificado | hist = treinamento feito antes do portal
   curso e instrutor = cadastros (empresa '*') | cfg = como a empresa é acompanhada (por funcionário ou por curso) */
const edTr = () => perm().trei === true;   // módulo geral: turmas, cursos, instrutores, campanhas e relatórios
/* dentro da empresa (matriz, funcionários e validades), a técnica faz o mesmo que o administrador e a secretária */
const edTrE = () => edTr() || (perm().trei === 'ver' && !ehCliente() && S.versaoServ >= 39);
const trRegs = (k, emp) => S.registros.filter(r => r.modulo === 'treinamento' && !r.excluido && r.dados.k === k && (!emp || r.empresa === emp));
const CURSO_BASE = { id: 'curso-brigada-nivel1', dados: { k: 'curso', nome: 'Brigada de Incêndio – Nível I Básico', nomeCert: 'CBMBA FORMAÇÃO DA BRIGADA DE INCÊNDIO - NÍVEL I BÁSICO', texto: 'concluiu o treinamento teórico e prático da Instrução Técnica – IT 17/2016 do decreto nº 16302 de 27 de agosto de 2015 do', carga: '8', meses: 12, blocos: [
  { t: 'TEÓRICA DE PRIMEIROS SOCORROS', c: '2h', i: 'Avaliação do Cenário, Mecanismo de Lesão e Número de Vítimas\nCausa de Obstrução e Liberação\nVentilação Artificial e Compressão Cardíaca Externa\nIdentificação dos Tipos de Ferimentos\nClassificação e Tratamento das Hemorragias\nClassificação e Tratamento de Queimaduras\nClassificação e Tratamento de Fraturas\nDesfibrilador Semiautomático Externo\nEmergências Clínicas – Reconhecimento e Tratamento\nClassificação e Tratamento em Estado de Choque\nMovimentação, Remoção e Transporte de Vítimas' },
  { t: 'PRÁTICA DE PRIMEIROS SOCORROS', c: '2h', i: 'Avaliação e reconhecimento dos riscos iminentes, mecanismo de lesão, número de vítimas e exame físico\nSinais e sintomas em adultos, crianças e bebês e desobstrução de vias aéreas\nTécnicas de RCP\nTécnicas de Curativos\nTécnicas de Hemostasia\nTécnicas de Tratamento de Queimaduras\nTécnicas de Imobilizações\nTécnicas de Atendimento a Emergências Clínicas\nTécnicas de Prevenção e Tratamento em Estado de Choque\nTécnicas de Movimentação, Remoção e Transporte de Vítimas' },
  { t: 'TEÓRICA DE COMBATE A INCÊNDIO', c: '2h', i: 'Objetivo do Curso de Brigadista\nResponsabilidade do Brigadista\nCombustão, seus elementos e reação em cadeia\nCondução, Convecção e Irradiação\nTécnicas de Prevenção\nConceitos, Organograma e Rotas de Fuga\nAvaliação Inicial' },
  { t: 'PRÁTICA DE COMBATE A INCÊNDIO', c: '2h', i: 'Isolamento, Abafamento, Resfriamento e Extinção Química\nÁgua, Pó, CO2, Espuma e Outros\nClassificação e Características de Incêndio\nEquipamento de Proteção Individual – EPI\nExtintores e Acessórios\nHidrantes, Mangueiras e Acessórios\nEquipamentos de Iluminação de Emergência, Sinalização e Comunicações\nAvaliação Inicial\nSistema de Chuveiros Automáticos' }] } };
const MESES_CIPA = 12;   // validade do treinamento da CIPA, renovado a cada gestão
const cursoSimples = (id, nome, meses = '') => ({ id, dados: { k: 'curso', nome, nomeCert: '', texto: 'concluiu o treinamento de', carga: '', meses, blocos: [] } });   // meses: '' = a definir, 0 = não vence
const CURSOS_BASE = [cursoSimples('curso-nr01-admissional', 'NR 1 – Admissional'), cursoSimples('curso-nr17-ergonomia', 'NR 17 – Ergonomia'), cursoSimples('curso-cipa', 'CIPA', MESES_CIPA), CURSO_BASE, cursoSimples('curso-empilhadeira', 'Operador de Empilhadeira'), cursoSimples('curso-epi', 'EPI'), cursoSimples('curso-nr12-maquinas', 'NR 12 – Máquinas e Equipamentos'), cursoSimples('curso-nr20-inflamaveis', 'NR 20 – Inflamáveis e Combustíveis')];
const cursos = () => { const mm = memoTr(); if (mm.c) return mm.c; const ids = new Set(S.registros.filter(r => r.modulo === 'treinamento' && r.dados.k === 'curso').map(r => r.id)); return mm.c = trRegs('curso').map(c => c.id === 'curso-cipa' && (c.dados.meses === '' || c.dados.meses == null) ? Object.assign({}, c, { dados: Object.assign({}, c.dados, { meses: MESES_CIPA }) }) : c).concat(CURSOS_BASE.filter(c => !ids.has(c.id))).sort((a, b) => a.dados.nome.localeCompare(b.dados.nome, 'pt-BR')); };
const curso = id => cursos().find(c => c.id === id), instrutores = () => trRegs('instrutor').sort((a, b) => a.dados.nome.localeCompare(b.dados.nome, 'pt-BR'));
const nomeInstr = d => (instrutores().find(x => x.id === d.instrutor) || { dados: { nome: d.instrutorNome || '—' } }).dados.nome;
const mesesTr = d => { if (d.meses !== '' && d.meses != null) return +d.meses; const c = curso(d.cursoId), m = c ? c.dados.meses : ''; return m === '' || m == null ? '' : +m; };   // turma sem validade própria segue a do curso
const fimTr = d => d.dataFim || d.data, vencTr = d => { const m = mesesTr(d); return m && fimTr(d) ? addMeses(fimTr(d), m) : ''; };
const etapasTr = d => [['data', 'Data e instrutor', d.confirmadaEm], ['part', 'Lista de participantes', d.partOkEm], ['lista', 'Lista de presença', d.listaEm], ['pres', 'Confirmação das presenças', d.presOkEm], ['anexo', 'Lista assinada', ((d.anexos || [])[0] || {}).em], ['cert', 'Certificados', d.certEm]].map(([k, nome, fim]) => ({ k, nome, fim: fim || '' }));
/* o que a secretária precisa fazer agora nesta turma; "aviso" leva ao mural */
function acaoTr(r) {
  const d = r.dados, h = hoje(); if (d.status !== 'Em andamento') return null;
  const f = d.data ? difDias(h, d.data) : null, q = f === null ? '' : f > 1 ? `Treinamento em ${f} dias` : f === 1 ? 'Treinamento amanhã' : f === 0 ? 'Treinamento hoje' : `Treinamento foi em ${fmtD(d.data).slice(0, 5)}`, cor = f !== null && f <= 3 ? 's-nc' : 's-ab';
  if (!d.confirmadaEm) return { k: 'data', nome: 'Confirmar data e instrutor', cor: d.sug && d.sug <= addDias(h, 3) ? 's-nc' : 's-ab', txt: d.sug ? 'Início previsto ' + fmtD(d.sug).slice(0, 5) : 'Sem data prevista', aviso: true };
  if (!d.partOkEm) { const n = d.pedidoEm ? difDias(d.pedidoEm, h) : 0; return d.pedidoEm ? { k: 'part', nome: `Lista de participantes pedida ao cliente ${n ? `há ${n} dia(s)` : 'hoje'}`, cor, txt: q, aviso: n >= 3 || f <= 7 } : { k: 'part', nome: 'Pedir a lista de participantes ao cliente', cor, txt: q, aviso: true }; }
  if (!d.listaEm && f >= 0) return { k: 'lista', nome: 'Emitir a lista de presença', cor, txt: q, aviso: true };
  if (!d.presOkEm) return fimTr(d) > h ? { k: 'pres', nome: 'Pronta, aguardando o dia do treinamento', cor: 's-pe', txt: q, aviso: false } : { k: 'pres', nome: 'Confirmar as presenças', cor: difDias(fimTr(d), h) > 2 ? 's-nc' : 's-ab', txt: q, aviso: true };
  if (!d.certEm) return { k: 'cert', nome: 'Emitir os certificados', cor: 's-ab', txt: q, aviso: true };
  return (d.anexos || []).length ? null : { k: 'anexo', nome: 'Anexar a lista de presença assinada', cor: 's-ab', txt: q, aviso: true };
}
/* ---------- controle de validade ---------- */
const cfgTr = emp => (trRegs('cfg', emp)[0] || { dados: { k: 'cfg', modo: 'func', fora: [] } }).dados;
const soDig = t => String(t || '').replace(/\D/g, ''), fmtCpf = t => { const n = soDig(t); return n.length === 11 ? n.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : String(t || '').trim(); };
const chNome = t => norm(String(t || '')).replace(/\s+/g, ' ').trim();
const cursoCipa = () => curso('curso-cipa') || cursos().find(c => /\bcipa\b/.test(norm(c.dados.nome)));
const cipaTr = r => r.modulo === 'cipa' && !r.excluido && r.dados.tipo === 'processo' && (r.dados.treino || {}).concluidoEm && r.dados.resultado;
/* treinamento da CIPA concluído no processo: entra aqui como evento calculado, sem criar outro registro */
const eventosCipa = emp => S.registros.filter(r => r.empresa === emp && cipaTr(r)).map(r => { const d = Object.assign({ candidatos: [] }, r.dados, { posse: r.dados.posse || {} }), t = d.treino, c = cursoCipa(), f = n => ((d.candidatos || []).find(x => x.nome === n) || {}).funcao || '';
  return { id: r.id, empresa: emp, modulo: 'treinamento', cipa: true, dados: { k: 'hist', curso: c ? c.dados.nome : 'CIPA', cursoId: c ? c.id : 'curso-cipa', data: t.ini, dataFim: t.fim || '', carga: t.carga, local: t.local, meses: '', participantes: membrosCipa(d).filter(m => (t.presentes || {})[m.nome]).map(m => ({ nome: m.nome, cpf: '', rg: '', funcao: m.rep === 'Empregados' ? f(m.nome) : '' })) } }; });
/* treinamento informado na lista de cipistas atuais (eleição feita antes do portal) */
const eventosCipistas = emp => { const r = cipReg(emp), c = cursoCipa(), l = r && r.dados.treino ? r.dados.l.filter(x => x.fez) : []; return l.length ? [{ id: r.id, empresa: emp, modulo: 'treinamento', dados: { k: 'hist', curso: c ? c.dados.nome : 'CIPA', cursoId: c ? c.id : 'curso-cipa', data: r.dados.treino, dataFim: '', carga: '', local: '', meses: '', participantes: l.map(x => ({ nome: x.nome, cpf: '', rg: '', funcao: x.funcao })) } }] : []; };
const eventosTr = emp => S.registros.filter(r => r.modulo === 'treinamento' && !r.excluido && r.empresa === emp && (r.dados.k === 'hist' || (r.dados.k === 'turma' && r.dados.presOkEm && r.dados.status !== 'Cancelada'))).concat(eventosCipa(emp), eventosCipistas(emp));
/* junta turmas, lançamentos antigos e datas da matriz; guarda o resultado até os registros mudarem */
let MEMO_TR = {}; const memoTr = () => MEMO_TR.r === S.registros ? MEMO_TR : (MEMO_TR = { r: S.registros, v: {} });
function baseTr(emp) {
  const mm = memoTr(); if (mm.v[emp]) return mm.v[emp];
  const cad = pessoasTr(emp), cip = cipistasDe(emp), idCip = (cursoCipa() || {}).id; { const ix = new Map(cad.map(p => [chNome(p.nome), p])); funLista(emp).forEach(f => { let p = ix.get(chNome(f.nome)); if (!p) { p = { nome: f.nome, cpf: '', mais: [], d: {} }; cad.push(p); ix.set(chNome(f.nome), p); } p.cargo = f.cargo; p.matr = f.matr; }); cip.l.forEach(x => { if (!ix.has(chNome(x.nome))) { const p = { nome: x.nome, cpf: '', cargo: x.funcao || '', mais: [], d: {} }; cad.push(p); ix.set(chNome(x.nome), p); } }); }   // a lista enviada pela empresa inclui quem falta e vale para a função
  const cfg = cfgTr(emp), mat = matTr(emp), ev = eventosTr(emp), m = new Map(), ps = new Map(), cpfDe = {}, pres = d => (d.participantes || []).filter(p => d.k === 'hist' || p.ok), fora = new Set(cfg.fora || []);
  if (idCip && !mat.cursos.includes(idCip) && (cip.l.length || ev.some(r => r.cipa))) mat.cursos = mat.cursos.concat(idCip);   // a coluna CIPA aparece mesmo se tiver sido tirada da matriz
  cad.concat(ev.flatMap(r => pres(r.dados))).forEach(p => { if (soDig(p.cpf).length === 11) cpfDe[chNome(p.nome)] = soDig(p.cpf); });
  const pkDe = p => soDig(p.cpf).length === 11 ? soDig(p.cpf) : cpfDe[chNome(p.nome)] || chNome(p.nome);
  const gente = (p, cargo) => { const pk = pkDe(p); let a = ps.get(pk); if (!a) ps.set(pk, a = { pk, nome: p.nome, cpf: '', cargo: '', matr: '', mais: p.mais || [], pks: [] }); a.matr = a.matr || p.matr || ''; a.cpf = a.cpf || p.cpf || ''; a.cargo = a.cargo || cargo || ''; [pk, chNome(p.nome)].forEach(k => { if (!a.pks.includes(k)) a.pks.push(k); }); return a; };
  const poe = (key, x) => { const a = m.get(key); if (!a || a.data < x.data) m.set(key, Object.assign({ key }, x)); };
  cad.forEach(p => { const a = gente(p, p.cargo); Object.keys(p.d || {}).forEach(c => { const cu = curso(c); if (cu) poe('p:' + a.pk + '|' + c, { manual: true, pessoa: a.nome, pk: a.pk, g: a, curso: cu.dados.nome, cursoId: c, data: p.d[c], venc: vencTr({ data: p.d[c], cursoId: c }), semVal: mesesTr({ cursoId: c }) === '' }); }); });
  ev.sort((a, b) => fimTr(b.dados).localeCompare(fimTr(a.dados))).forEach(r => { const d = r.dados, x = { r, curso: d.curso, cursoId: d.cursoId, data: fimTr(d), venc: vencTr(d), semVal: mesesTr(d) === '' };
    if (cfg.modo === 'curso') return poe('c:' + d.cursoId, Object.assign(x, { n: pres(d).length }));
    const l = pres(d); if (!l.length) return poe('t:' + d.cursoId, Object.assign(x, { pessoa: '(turma sem nomes)', pk: '' }));
    l.forEach(p => { const a = gente(p, p.funcao); poe('p:' + a.pk + '|' + d.cursoId, Object.assign({}, x, { pessoa: a.nome, pk: a.pk, g: a })); }); });
  // quem estava na lista da empresa e saiu dela passa para Desligados sozinho, com o histórico guardado; se voltar à lista, volta para a matriz
  const naL = new Set(funLista(emp).map(f => chNome(f.nome))), foi = new Set(funMeses(emp).flatMap(x => x.dados.sai || []).map(x => chNome(x[1]))), saiuL = p => p.pks.some(k => foi.has(k)) && !p.pks.some(k => naL.has(k));
  // CIPA: obrigatório só para os cipistas atuais. Para os demais, um treinamento antigo fica no histórico, sem contar nem avisar
  const ehCip = p => p.pks.some(k => cip.m.has(k)), foraCip = (p, c) => !!cip.l.length && c === idCip && !ehCip(p);
  const obrig = (p, c) => mat.cursos.includes(c) && (c === idCip ? ehCip(p) : mat.todos.includes(c) || ((mat.cargos[chNome(p.cargo)] || {}).c || []).includes(c) || (p.mais || []).includes(c));
  return mm.v[emp] = { cfg, mat, m, fora, obrig, cip, idCip, foraCip, pessoas: [...ps.values()], saiuL, foraP: p => p.pks.some(k => fora.has('f:' + k)) || saiuL(p), foraC: (p, c) => p.pks.some(k => fora.has('p:' + k + '|' + c)) };
}
function validTr(emp, comFora) {
  const b = baseTr(emp), l = [...b.m.values()].map(x => x.g ? Object.assign({}, x, { funcao: x.g.cargo }) : x);
  if (b.cfg.modo !== 'curso') b.pessoas.forEach(p => b.mat.cursos.forEach(c => { const key = 'p:' + p.pk + '|' + c; if (curso(c) && b.obrig(p, c) && !b.m.has(key)) l.push({ key, falta: true, pessoa: p.nome, pk: p.pk, g: p, funcao: p.cargo, curso: curso(c).dados.nome, cursoId: c, data: '', venc: '' }); }));
  const fora = x => b.fora.has(x.key) || (x.g && (b.foraP(x.g) || b.foraC(x.g, x.cursoId) || b.foraCip(x.g, x.cursoId)));
  const or = x => x.falta ? '8' : x.venc || '9'; return l.filter(x => comFora ? fora(x) : !fora(x)).sort((a, b) => or(a).localeCompare(or(b)) || String(a.pessoa || '').localeCompare(b.pessoa || '', 'pt-BR'));
}
const stTr = x => { const v = x.venc; return x.falta ? ['s-nc', 'A fazer', 4] : !v ? (x.semVal ? ['s-ab', 'Definir validade', 5] : ['s-na', 'Não vence', 3]) : v < hoje() ? ['s-nc', 'Vencido', 0] : v <= addDias(hoje(), DIAS_AVISO) ? ['s-ab', v === hoje() ? 'Vence hoje' : `Vence em ${difDias(hoje(), v)} dia(s)`, 1] : ['s-ok', 'Em dia', 2]; };
const empsTr = () => [...new Set(S.registros.filter(r => r.modulo === 'treinamento' && !r.excluido && (r.dados.k === 'hist' || r.dados.k === 'pessoas' || (r.dados.k === 'turma' && r.dados.presOkEm)) || cipaTr(r) || (r.modulo === 'cipa' && !r.excluido && r.dados.tipo === 'cipistas') || (r.modulo === 'funcionarios' && !r.excluido && (r.dados.l || []).length)).map(r => r.empresa))].filter(id => empresa(id));
const resumoTr = () => empsTr().map(id => { const v = validTr(id).map(x => stTr(x)[2]), n = k => v.filter(x => x === k).length; return { id, total: v.length, venc: n(0), prox: n(1), falta: n(4) }; }).sort((a, b) => b.venc - a.venc || b.prox - a.prox || nomeEmp(empresa(a.id)).localeCompare(nomeEmp(empresa(b.id)), 'pt-BR'));

/* ---------- matriz de treinamento (empresas acompanhadas por funcionário) ----------
   matriz = cursos da empresa e o que é obrigatório para todos e por cargo; pessoas = funcionários, em blocos de 60.
   Quem só aparece em turma ou lançamento antigo também entra no quadro, mesmo sem cadastro. */
const matTr = emp => Object.assign({ k: 'matriz', cursos: CURSOS_BASE.map(c => c.id), todos: [], cargos: {} }, (trRegs('matriz', emp)[0] || {}).dados);
const mesmaPessoa = (a, b) => { const x = soDig(a.cpf), y = soDig(b.cpf); return x.length === 11 && y.length === 11 ? x === y : chNome(a.nome) === chNome(b.nome); };
function pessoasTr(emp) {
  const l = []; trRegs('pessoas', emp).sort((a, b) => a.criado < b.criado ? -1 : 1).forEach(r => (r.dados.l || []).forEach(p => { const a = l.find(x => mesmaPessoa(x, p)); if (!a) return l.push(Object.assign({ _r: r.id }, JSON.parse(JSON.stringify(p)))); a.cpf = a.cpf || p.cpf; a.cargo = a.cargo || p.cargo; a.mais = [...new Set((a.mais || []).concat(p.mais || []))]; Object.keys(p.d || {}).forEach(c => { if (!(a.d[c] >= p.d[c])) a.d[c] = p.d[c]; }); }));
  return l;
}
async function gravaPessoas(E, muda) {
  const regs = trRegs('pessoas', E), l = pessoasTr(E), g = {}; muda(l); regs.forEach(r => { g[r.id] = []; });
  l.forEach(p => { let k = p._r; if (!k || !g[k]) { k = Object.keys(g).find(x => g[x].length < 60) || 'n' + Object.keys(g).length; g[k] = g[k] || []; } delete p._r; g[k].push(p); });
  for (const k of Object.keys(g)) { const r = regs.find(x => x.id === k); if (r && JSON.stringify(r.dados.l) === JSON.stringify(g[k])) continue; await salvarRegistro('treinamento', r ? k : null, hoje(), { k: 'pessoas', l: g[k] }, E, true); }
  sincronizar();
}
const achaPessoa = (l, p) => { let a = l.find(x => mesmaPessoa(x, p)); if (!a) { a = { nome: p.nome, cpf: p.cpf || '', cargo: p.cargo || '', mais: [], d: {} }; l.push(a); } a.mais = a.mais || []; a.d = a.d || {}; return a; };
const salvaMat = (E, m) => salvarRegistro('treinamento', 'trmat-' + E, hoje(), Object.assign(matTr(E), m), E);
let TRM = { q: '', cargo: '', st: '' };
/* desligados: quem saiu da lista da empresa (com o mês) e quem a equipe marcou como "Saiu da empresa". Não contam nos números nem geram aviso */
function desligados(E) {
  const b = baseTr(E), nl = new Set(funLista(E).map(f => chNome(f.nome))), m = new Map(), tr = p => p ? [...b.m.values()].filter(x => x.g === p).sort((x, y) => (y.data || '').localeCompare(x.data || '')) : [], ps = new Map(b.pessoas.flatMap(p => p.pks.map(k => [k, p]))), vistos = new Set();
  funMeses(E).forEach(r => (r.dados.sai || []).forEach(([matr, nome, cargo]) => { const k = chNome(nome), p = ps.get(k); if (m.has(k) || nl.has(k) || (p && (vistos.has(p) || !b.foraP(p)))) return; if (p) vistos.add(p); m.set(k, { nome, matr, cargo, mes: r.dados.mes, tr: tr(p) }); }));
  b.pessoas.forEach(p => { if (b.foraP(p) && !vistos.has(p)) m.set('p:' + p.pk, { nome: p.nome, matr: p.matr, cargo: p.cargo, mes: '', tr: tr(p) }); });
  return [...m.values()].sort((x, y) => x.nome.localeCompare(y.nome, 'pt-BR'));
}
const htmlDeslig = l => l.length ? `<details class="sec" style="margin-top:20px"><summary style="padding:14px 20px;font-weight:600;cursor:pointer">Desligados · ${l.length}</summary><div style="padding:0 20px 16px;overflow:auto"><p class="hint" style="margin:0 0 10px">Não contam nos números nem geram aviso. Toque no nome para ver os treinamentos.</p><table class="list"><thead><tr><th>Funcionário</th><th class="hide-m">Função</th><th>Situação</th></tr></thead><tbody>${l.map((p, i) => `<tr class="cl" data-dl="${i}"><td><b>${esc(p.nome)}</b>${p.matr ? `<br><span class="hint">Mat. ${esc(p.matr)}</span>` : ''}</td><td class="hide-m">${esc(p.cargo) || '—'}</td><td><span class="tag s-na">Desligado</span>${p.mes ? `<br><span class="hint">${mesExt(p.mes)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div></details>` : '';
const deslDet = p => dialogo(`<h3 style="margin-top:0">${esc(p.nome)}</h3><p><span class="tag s-na">Desligado</span>${p.mes ? ` Saiu na lista de ${mesExt(p.mes).toLowerCase()}.` : ''}</p><p class="hint">${esc([p.matr && 'Matrícula ' + p.matr, p.cargo].filter(Boolean).join(' · '))}</p><div style="max-height:45vh;overflow:auto">${p.tr.length ? p.tr.map(x => `<div style="padding:8px 0;border-top:1px solid var(--bd)"><b>${esc(x.curso)}</b><br><span class="hint">Realizado em ${fmtD(x.data) || '—'}${x.venc ? `, validade até ${fmtD(x.venc)}` : ''}</span></div>`).join('') : '<p class="hint">Nenhum treinamento registrado.</p>'}</div><div class="dlgbar"><button id="hX">Fechar</button></div>`, fim => { $('#hX').onclick = () => fim(); });
function linhasMat(E) {
  const b = baseTr(E), cs = b.mat.cursos.map(curso).filter(Boolean);
  const l = b.pessoas.filter(p => !b.foraP(p)).map(p => ({ p, cel: cs.map(c => { const x = b.m.get('p:' + p.pk + '|' + c.id), ob = b.obrig(p, c.id), na = b.foraC(p, c.id); return { c, x, ob, na, s: na ? ['s-na', 'Não se aplica', 9] : x && b.foraCip(p, c.id) ? ['s-na', 'Não é cipista', 9] : x ? stTr(x) : ob ? stTr({ falta: true }) : null }; }) })).sort((a, b) => a.p.nome.localeCompare(b.p.nome, 'pt-BR'));
  return { b, cs, l };
}
const semValidade = cs => cs.filter(c => c.dados.meses === '' || c.dados.meses == null);
function trMatriz() {
  const E = TRV.emp, ed = edTrE(), { b, cs, l } = linhasMat(E), dl = desligados(E), q = norm(TRM.q), n = k => l.reduce((a, x) => a + x.cel.filter(c => c.s && c.s[2] === k).length, 0), cargos = [...new Set(l.map(x => x.p.cargo).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR')), sv = semValidade(cs), semDef = cargos.filter(c => !b.mat.cargos[chNome(c)]).length && !b.mat.todos.length;
  const f = l.filter(x => (!q || norm(x.p.nome + ' ' + x.p.cargo).includes(q)) && (!TRM.cargo || x.p.cargo === TRM.cargo) && (!TRM.st || x.cel.some(c => c.s && String(c.s[2]) === TRM.st)));
  $('#trC').innerHTML = `<div class="cards"><div class="card"><b>${l.length}</b><span>Funcionários</span></div><div class="card ${n(0) ? 'alert' : ''}"><b>${n(0)}</b><span>Vencidos</span></div><div class="card"><b>${n(1)}</b><span>Vencem em até ${DIAS_AVISO} dias</span></div><div class="card ${n(4) ? 'alert' : ''}"><b>${n(4)}</b><span>Obrigatórios a fazer</span></div></div>
   ${ed && sv.length ? `<div class="aviso">Falta definir a validade de: <b>${sv.map(c => esc(c.dados.nome)).join(', ')}</b>. Sem isso o portal não avisa o vencimento. <a href="#" id="mV">Definir agora</a></div>` : ''}${ed && l.length && semDef ? '<div class="aviso">Informe quais treinamentos são obrigatórios em <b>Obrigatórios por cargo</b>. Até lá, o quadro mostra só o que já foi feito.</div>' : ''}
   ${l.length && !b.cip.l.length && cs.some(c => c.id === b.idCip) ? `<div class="aviso">Os cipistas atuais desta empresa não foram informados, por isso o treinamento de CIPA não aparece como obrigatório para ninguém. ${perm().lancar ? '<a href="#" id="mCi">Listar cipistas atuais</a>' : ''}</div>` : ''}
   ${(i => { if (!i) return ''; const { sai, volta } = funConfere(E); return `<p class="hint" style="margin:0 0 12px">Lista da empresa: ${i.n} funcionário(s), atualizada em ${fmtD(i.em)}.</p>${sai.length + volta.length ? `<div class="aviso">${sai.length ? `<b>${sai.length} pessoa(s)</b> da matriz não está(ão) na lista enviada pela empresa. ` : ''}${volta.length ? `<b>${volta.length} pessoa(s)</b> da lista está(ão) como saída na matriz. ` : ''}${ed ? '<a href="#" id="mF">Conferir</a>' : ''}</div>` : ''}`; })(funInfo(E))}
   ${ed ? `<div class="toolbar"><button class="pri" id="mP">+ Funcionário</button><label class="btn">Importar planilha<input type="file" id="mI" accept=".xlsx,.xls,.csv" hidden></label><button id="mO">Obrigatórios por cargo</button><button id="mC">Incluir ou tirar cursos</button></div>` : ''}
   <div class="toolbar"><input id="mQ" placeholder="Buscar por nome ou cargo…" value="${esc(TRM.q)}"><select id="mG" aria-label="Cargo"><option value="">Todos os cargos</option>${cargos.map(c => `<option ${TRM.cargo === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><select id="mS" aria-label="Situação">${[['', 'Todas as situações'], ['0', 'Com vencido'], ['1', `Vencendo em até ${DIAS_AVISO} dias`], ['4', 'Com obrigatório a fazer']].map(([k, t]) => `<option value="${k}" ${TRM.st === k ? 'selected' : ''}>${t}</option>`).join('')}</select><div class="sp"></div><button id="mD"><em class="i i-doc"></em> PDF</button><button id="mX">Planilha</button></div>
   ${f.length ? `<div class="matw"><table class="mat"><thead><tr><th scope="col">Funcionário</th><th scope="col">Cargo</th>${cs.map(c => `<th scope="col">${esc(c.dados.nome)}</th>`).join('')}</tr></thead><tbody>${f.map(x => { const i = l.indexOf(x); return `<tr><th scope="row"><button class="lnk" data-mp="${i}">${esc(x.p.nome)}</button>${x.p.matr ? `<small style="display:block;font-weight:400;color:var(--mut)">Mat. ${esc(x.p.matr)}</small>` : ''}</th><td>${esc(x.p.cargo) || '<span class="hint">sem cargo</span>'}</td>${x.cel.map((c, j) => `<td><button class="mc ${c.s ? c.s[0] : ''}" data-mc="${i}.${j}" aria-label="${esc(x.p.nome)}, ${esc(c.c.dados.nome)}: ${c.s ? esc(c.s[1]) : 'não obrigatório'}">${!c.s ? '—' : c.x ? `<b>${fmtD(c.x.venc || c.x.data)}</b><small>${c.s[1]}</small>` : `<small>${c.s[1]}</small>`}</button></td>`).join('')}</tr>`; }).join('')}</tbody></table></div><p class="hint">A data é a do vencimento; quando o curso não vence, é a de realização. Toque no nome ou no quadro para ver${ed ? ' ou alterar' : ''}.</p>` : `<div class="empty">${l.length ? 'Nada neste filtro.' : 'Nenhum funcionário ainda. Inclua um a um, ou importe a planilha com nome, CPF e cargo. Quem participar de uma turma entra sozinho.'}</div>`}${htmlDeslig(dl)}`;
  $$('[data-dl]').forEach(t => t.onclick = () => deslDet(dl[+t.dataset.dl]));
  const re = trMatriz; $('#mQ').oninput = e => { TRM.q = e.target.value; const p = e.target.selectionStart; re(); $('#mQ').focus(); $('#mQ').setSelectionRange(p, p); }; $('#mG').onchange = e => { TRM.cargo = e.target.value; re(); }; $('#mS').onchange = e => { TRM.st = e.target.value; re(); };
  $$('[data-mp]').forEach(x => x.onclick = () => pessoaForm(E, l[+x.dataset.mp].p)); $$('[data-mc]').forEach(x => x.onclick = () => { const [i, j] = x.dataset.mc.split('.'); celForm(E, l[+i].p, l[+i].cel[+j]); });
  $('#mD').onclick = () => f.length ? pdfMatriz(E, cs, f) : toast('Nada para imprimir.'); $('#mX').onclick = () => xlsMatriz(E, cs, l);
  if ($('#mCi')) $('#mCi').onclick = e => { e.preventDefault(); const r = cipReg(E); if (r && !podeEditar(r)) return toast('A lista foi feita por outra pessoa. Peça ao administrador para alterar.', 5000); cipistasForm(E, reMat); };
  if ($('#mF')) $('#mF').onclick = e => { e.preventDefault(); funDif(E); };
  if (!ed) return; $('#mP').onclick = () => pessoaForm(E); $('#mO').onclick = () => cargosMat(E); $('#mC').onclick = () => cursosMat(E); if ($('#mV')) $('#mV').onclick = e => { e.preventDefault(); validadesMat(cs); };
  $('#mI').onchange = async e => { const a = e.target.files[0]; e.target.value = ''; if (a) importaMat(E, a, cs); };
}
const reMat = () => { const y = window.scrollY, w = $('.matw'), x = w ? w.scrollLeft : 0; trMatriz(); window.scrollTo(0, y); if ($('.matw')) $('.matw').scrollLeft = x; };
const salvaFora = (E, muda) => { const r = trRegs('cfg', E)[0], c = cfgTr(E); return salvarRegistro('treinamento', r ? r.id : 'trcfg-' + E, hoje(), Object.assign({}, c, { k: 'cfg', fora: muda(c.fora || []) }), E); };
function pessoaForm(E, p) {
  const b = baseTr(E), ed = edTrE(), cad = p && pessoasTr(E).find(x => mesmaPessoa(x, p)), cs = b.mat.cursos.map(curso).filter(Boolean), cargos = [...new Set(b.pessoas.map(x => x.cargo).concat(Object.values(b.mat.cargos).map(x => x.nome)).filter(Boolean))], temEv = p && [...b.m.values()].some(x => x.pk === p.pk && !x.manual), mais = (cad || {}).mais || [];
  dialogo(`<h3 style="margin-top:0">${p ? 'Funcionário' : 'Novo funcionário'}</h3><div class="in2"><div class="f"><label>Nome completo *</label><input id="fN" value="${esc((p || {}).nome)}"></div><div class="duo"><div class="f"><label>Cargo *</label><input id="fC" list="fL" autocomplete="off" value="${esc((p || {}).cargo)}" ${p && p.matr ? 'readonly title="Vem da lista enviada pela empresa"' : ''}><datalist id="fL">${cargos.map(c => `<option value="${esc(c)}">`).join('')}</datalist></div><div class="f"><label>CPF</label><input id="fP" inputmode="numeric" value="${esc((p || {}).cpf)}"></div></div>
    <div class="f"><label>Treinamentos obrigatórios só para esta pessoa</label><div class="opts">${cs.filter(c => c.id !== b.idCip).map(c => `<label><input type="checkbox" name="fM" value="${esc(c.id)}" ${mais.includes(c.id) ? 'checked' : ''}>${esc(c.dados.nome)}</label>`).join('')}</div>${p && p.matr ? `<span class="hint">Matrícula ${esc(p.matr)}. A função vem da lista enviada pela empresa.</span>` : ''}<span class="hint">Ex.: brigadista. Os do cargo já valem para todos do cargo. O de CIPA vem sozinho para os cipistas, pelo módulo CIPA.</span></div></div>
   <div class="dlgbar">${p && ed ? `<button class="dan" id="fS">Saiu da empresa</button>${cad && !temEv && !p.matr ? '<button class="dan" id="fE">Excluir</button>' : ''}<div style="flex:1"></div>` : ''}<button id="fX">Fechar</button>${ed ? '<button class="pri" id="fO">Salvar</button>' : ''}</div>`, fim => {
    $('#fX').onclick = () => fim(); if (!ed) $$('#dlgB input').forEach(x => x.disabled = true);
    if ($('#fS')) $('#fS').onclick = async () => { fim(); if (!(await confirma(`${p.nome} sai da matriz e dos avisos. O histórico fica guardado e dá para voltar em Validades.`, 'Confirmar saída'))) return; await salvaFora(E, l => l.concat('f:' + p.pk)); toast('Funcionário fora do acompanhamento'); reMat(); };
    if ($('#fE')) $('#fE').onclick = async () => { fim(); if (!(await confirma('Excluir este funcionário e as datas lançadas nele?', 'Excluir'))) return; await gravaPessoas(E, l => l.splice(l.findIndex(x => mesmaPessoa(x, p)), 1)); reMat(); };
    if ($('#fO')) $('#fO').onclick = async () => { const n = { nome: $('#fN').value.replace(/\s+/g, ' ').trim(), cargo: $('#fC').value.replace(/\s+/g, ' ').trim(), cpf: fmtCpf($('#fP').value) }, ms = $$('input[name=fM]:checked').map(x => x.value).concat(mais.filter(c => c === b.idCip)); if (!n.nome) return toast('Informe o nome.'); if (!n.cargo) return toast('Informe o cargo.'); if (n.cpf && !cpfVale(n.cpf)) return toast('CPF inválido. Confira o número.');
      if (b.pessoas.some(x => mesmaPessoa(x, n) && (!p || x.pk !== p.pk))) return toast('Este funcionário já está na matriz.', 4000); if (temEv && chNome(n.nome) !== chNome(p.nome) && !soDig(p.cpf)) return toast('Este nome já tem treinamento registrado sem CPF. Informe primeiro o CPF e salve; depois corrija o nome.', 7000);
      await gravaPessoas(E, l => { const a = achaPessoa(l, p || n); Object.assign(a, n, { mais: ms }); }); fim(); toast('Funcionário salvo'); reMat(); };
  });
}
function celForm(E, p, { c, x, ob, na, s }) {
  const ed = edTrE(), cad = pessoasTr(E).find(y => mesmaPessoa(y, p)) || { d: {}, mais: [] }, dm = (cad.d || {})[c.id] || '', b = baseTr(E), cargo = b.obrig(Object.assign({}, p, { mais: [] }), c.id);
  dialogo(`<h3 style="margin-top:0">${esc(c.dados.nome)}</h3><p>${esc(p.nome)}${p.cargo ? ' · ' + esc(p.cargo) : ''}</p><p>${s ? `<span class="tag ${s[0]}">${esc(s[1])}</span>` : '<span class="hint">Não obrigatório</span>'}${x ? ` Realizado em <b>${fmtD(x.data)}</b>${x.venc ? `, vence em <b>${fmtD(x.venc)}</b>` : ''}${x.manual ? '' : ' (turma ou lançamento)'}` : ''}</p>
   ${ed ? `<div class="f"><label>Data do último treinamento</label><input type="date" id="kD" max="${hoje()}" value="${esc(dm)}"><span class="hint">Use para treinamentos feitos fora do portal. Se houver turma mais nova, vale a mais nova.</span></div><div class="opts" style="margin-top:14px">${c.id === b.idCip ? `<span class="hint" style="flex-basis:100%">${cargo ? 'Obrigatório por ser cipista.' : 'Obrigatório só para os cipistas atuais, que vêm do módulo CIPA.'}</span>` : cargo ? '' : `<label><input type="checkbox" id="kM" ${(cad.mais || []).includes(c.id) ? 'checked' : ''}>Obrigatório para esta pessoa</label>`}<label><input type="checkbox" id="kN" ${na ? 'checked' : ''}>Não se aplica a esta pessoa</label></div>` : ''}
   <div class="dlgbar"><button id="kX">Fechar</button>${ed ? '<button class="pri" id="kO">Salvar</button>' : ''}</div>`, fim => {
    $('#kX').onclick = () => fim(); if ($('#kO')) $('#kO').onclick = async () => { const v = $('#kD').value, m = $('#kM') && $('#kM').checked, n = $('#kN').checked; if (v > hoje()) return toast('A data não pode ser futura. Informe quando o treinamento foi feito, não o vencimento.', 5000);
      await gravaPessoas(E, l => { const a = achaPessoa(l, p); if (v) a.d[c.id] = v; else delete a.d[c.id]; if ($('#kM')) a.mais = a.mais.filter(y => y !== c.id).concat(m ? [c.id] : []); });
      if (n !== !!na) await salvaFora(E, l => n ? l.concat('p:' + p.pk + '|' + c.id) : l.filter(k => !p.pks.some(z => k === 'p:' + z + '|' + c.id))); fim(); toast('Salvo'); reMat(); };
  });
}
function cargosMat(E) {
  const b = baseTr(E), cs = b.mat.cursos.map(curso).filter(c => c && c.id !== b.idCip), m = new Map(Object.entries(b.mat.cargos).map(([k, v]) => [k, v.nome])); b.pessoas.forEach(p => { if (p.cargo && !m.has(chNome(p.cargo))) m.set(chNome(p.cargo), p.cargo); }); VIEW = null; SUJO = false;
  const linhas = [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR')), ck = (k, c, on) => `<td><input type="checkbox" data-g="${esc(k)}" value="${esc(c.id)}" ${on ? 'checked' : ''} aria-label="${esc(c.dados.nome)}"></td>`;
  $('#view').innerHTML = topo('Obrigatórios por cargo') + `<p class="hint" style="margin-top:-8px">Marque o que cada cargo precisa ter. A primeira linha vale para todos. Brigada, que é de algumas pessoas, você marca no nome do funcionário. CIPA não entra aqui: vale sozinha para os cipistas do módulo CIPA.</p><div class="matw"><table class="mat cg"><thead><tr><th scope="col">Cargo</th>${cs.map(c => `<th scope="col">${esc(c.dados.nome)}</th>`).join('')}</tr></thead><tbody><tr class="tds"><th scope="row">Todos os cargos</th>${cs.map(c => ck('*', c, b.mat.todos.includes(c.id))).join('')}</tr>${linhas.map(([k, n]) => `<tr><th scope="row">${esc(n)}</th>${cs.map(c => ck(k, c, ((b.mat.cargos[k] || {}).c || []).includes(c.id))).join('')}</tr>`).join('')}</tbody></table></div>${linhas.length ? '' : '<p class="hint">Os cargos aparecem aqui conforme você inclui os funcionários.</p>'}
   <div class="formbar"><div style="flex:1"></div><button id="gV">Voltar</button><button class="pri" id="gS">Salvar</button></div>`;
  const volta = () => trTela(E, 'mat'); ligaVolta(volta); $('#gV').onclick = () => sairTela(volta); $$('[data-g]').forEach(x => x.onchange = () => { SUJO = true; });
  $('#gS').onclick = async () => { const g = k => $$('[data-g]').filter(x => x.dataset.g === k && x.checked).map(x => x.value), cg = {}; linhas.forEach(([k, n]) => { cg[k] = { nome: n, c: g(k) }; }); await salvaMat(E, { todos: g('*'), cargos: cg }); SUJO = false; toast('Obrigatórios salvos'); volta(); }; window.scrollTo(0, 0);
}
function cursosMat(E) {
  const m = matTr(E);
  dialogo(`<h3 style="margin-top:0">Cursos da matriz</h3><p class="hint">Marque os que aparecem no quadro desta empresa.</p><div class="tesc">${cursos().map(c => `<label><input type="checkbox" value="${esc(c.id)}" ${m.cursos.includes(c.id) ? 'checked' : ''}><span>${esc(c.dados.nome)}</span></label>`).join('')}</div><div class="f" style="margin-top:14px"><label>Incluir outro curso</label><div class="agn"><input id="oN" placeholder="Ex.: NR 35 – Trabalho em altura" maxlength="100"><input id="oM" inputmode="numeric" placeholder="Validade (meses)" style="max-width:150px"></div><span class="hint">Validade: 0 se não vence. O curso novo fica disponível para todas as empresas.</span></div><div class="dlgbar"><button id="oX">Cancelar</button><button class="pri" id="oO">Salvar</button></div>`, fim => {
    $('#oX').onclick = () => fim(); $('#oO').onclick = async () => { const n = $('#oN').value.trim(), v = $('#oM').value.trim(), on = $$('.tesc input:checked').map(x => x.value); if (n && cursos().some(c => chNome(c.dados.nome) === chNome(n))) return toast('Este curso já está na lista.'); if (v && !/^\d{1,3}$/.test(v)) return toast('Informe a validade em meses.');
      if (n) on.push((await salvarRegistro('treinamento', null, hoje(), { k: 'curso', nome: n, nomeCert: '', texto: 'concluiu o treinamento de', carga: '', meses: v === '' ? '' : +v, blocos: [] }, '*', true)).id); if (!on.length) return toast('Marque pelo menos um curso.');
      await salvaMat(E, { cursos: m.cursos.filter(c => on.includes(c)).concat(on.filter(c => !m.cursos.includes(c))) }); fim(); toast('Cursos da matriz salvos'); reMat(); };
  });
}
function validadesMat(cs) {
  dialogo(`<h3 style="margin-top:0">Validade dos cursos</h3><p class="hint">Em meses, contados da data do treinamento. Use 0 para o que não vence. Vale para todas as empresas.</p>${cs.map((c, i) => `<div class="tdias" style="grid-template-columns:1fr 90px"><span>${esc(c.dados.nome)}</span><input data-vc="${i}" inputmode="numeric" value="${esc(c.dados.meses ?? '')}" aria-label="Validade de ${esc(c.dados.nome)}"></div>`).join('')}<div class="dlgbar"><button id="zX">Cancelar</button><button class="pri" id="zO">Salvar</button></div>`, fim => {
    $('#zX').onclick = () => fim(); $('#zO').onclick = async () => { const v = $$('[data-vc]').map(x => x.value.trim()); if (v.some(x => x && !/^\d{1,3}$/.test(x))) return toast('Informe só o número de meses.'); for (let i = 0; i < cs.length; i++) { const n = v[i] === '' ? '' : +v[i]; if (n !== (cs[i].dados.meses ?? '')) await salvarRegistro('treinamento', cs[i].id, hoje(), Object.assign({}, cs[i].dados, { meses: n }), '*', true); } sincronizar(); fim(); toast('Validades salvas'); reMat(); };
  });
}
/* planilha: cabeçalho com Nome, CPF, Cargo e uma coluna por curso, com a data do último treinamento */
const dataPlan = v => { if (v instanceof Date) return dataCel(new Date(v.getTime() + 432e5)).slice(0, 10); const m = String(v || '').trim().match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/); if (!m) return /^\d{4}-\d{2}-\d{2}$/.test(String(v).trim()) ? String(v).trim() : ''; const a = m[3].length === 2 ? '20' + m[3] : m[3], i = `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, d = new Date(i + 'T12:00'); return !isNaN(d) && d.getDate() === +m[1] ? i : ''; };
function cursoColuna(t, cs) {
  const n = chNome(t); if (!n) return null; const e = cs.find(c => chNome(c.dados.nome) === n); if (e) return e; const nr = x => { const m = chNome(x).match(/\bnr\s*-?\s*0*(\d{1,2})\b/); return m ? m[1] : ''; }; const a = nr(t); if (a) { const l = cs.filter(c => nr(c.dados.nome) === a); return l.length === 1 ? l[0] : null; }
  const l = cs.filter(c => chNome(c.dados.nome).split(/[^a-z0-9]+/).some(w => w.length > 2 && !['treinamento', 'para', 'nivel', 'basico'].includes(w) && n.split(/[^a-z0-9]+/).includes(w))); return l.length === 1 ? l[0] : null;
}
async function importaMat(E, arq, cs) {
  let ls; busy(true, 'Lendo planilha…'); try { await carregaXlsx(); const wb = XLSX.read(await arq.arrayBuffer(), { type: 'array', cellDates: true }); ls = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }); } catch (x) { return toast(x.message || 'Não foi possível ler a planilha.', 5000); } finally { busy(false); }
  const ic = ls.slice(0, 15).findIndex(l => l.some(x => /^(nome|colaborador|funcionario|empregado)/.test(chNome(x)))); if (ic < 0) return toast('Não encontrei a coluna "Nome". Baixe o modelo no botão Planilha.', 6000);
  const cab = ls[ic].map(x => String(x)), col = { nome: -1, cpf: -1, cargo: -1 }, cc = [], fora = []; cab.forEach((t, i) => { const n = chNome(t); if (!n || /^(n|no|n°|nº|item)$/.test(n)) return; if (col.nome < 0 && /^(nome|colaborador|funcionario|empregado)/.test(n)) col.nome = i; else if (col.cpf < 0 && /cpf/.test(n)) col.cpf = i; else if (col.cargo < 0 && /^(cargo|funcao)/.test(n)) col.cargo = i; else { const c = cursoColuna(t, cs); if (c && !cc.some(x => x[1] === c.id)) cc.push([i, c.id]); else fora.push(t.trim()); } });
  const ps = []; let dts = 0, fut = 0, ruim = 0; ls.slice(ic + 1).forEach(l => { const nome = String(l[col.nome] || '').replace(/\s+/g, ' ').trim(); if (!/[a-zA-ZÀ-ú]{2}/.test(nome)) return; let cpf = col.cpf < 0 ? '' : soDig(l[col.cpf]); if (/^\d{9,10}$/.test(cpf)) cpf = cpf.padStart(11, '0'); if (!cpfVale(cpf)) cpf = ''; const p = { nome: nome.slice(0, 100), cpf: fmtCpf(cpf), cargo: col.cargo < 0 ? '' : String(l[col.cargo] || '').replace(/\s+/g, ' ').trim().slice(0, 80), d: {} };
    cc.forEach(([i, c]) => { const v = l[i]; if (v === '' || v == null) return; const d = dataPlan(v); if (!d) ruim++; else if (d > hoje()) fut++; else { p.d[c] = d; dts++; } }); ps.push(p); });
  if (!ps.length) return toast('Nenhum funcionário na planilha.'); const at = baseTr(E).pessoas, nv = ps.filter(p => !at.some(x => mesmaPessoa(x, p))).length;
  if (!(await confirma(`${ps.length} funcionário(s), ${nv} novo(s), e ${dts} data(s) de treinamento.${fora.length ? ` Colunas não reconhecidas: ${fora.slice(0, 6).join(', ')}.` : ''}${fut ? ` ${fut} data(s) futura(s) ficam de fora: a planilha precisa ter a data em que o treinamento foi feito, não o vencimento.` : ''}${ruim ? ` ${ruim} célula(s) sem data válida ficam de fora.` : ''} Importar?`, 'Importar'))) return;
  await gravaPessoas(E, l => ps.forEach(p => { const a = achaPessoa(l, p); if (p.cargo) a.cargo = p.cargo; if (p.cpf) a.cpf = p.cpf; Object.assign(a.d, p.d); })); toast('Planilha importada'); reMat();
}
async function xlsMatriz(E, cs, l) {
  busy(true, 'Gerando planilha…'); try { await carregaXlsx(); const ws = XLSX.utils.aoa_to_sheet([['Nome', 'CPF', 'Cargo', ...cs.map(c => c.dados.nome)], ...l.map(x => [x.p.nome, x.p.cpf || '', x.p.cargo, ...x.cel.map(c => c.x ? fmtD(c.x.data) : '')])]); ws['!cols'] = [{ wch: 34 }, { wch: 16 }, { wch: 24 }, ...cs.map(() => ({ wch: 18 }))]; const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Matriz'); XLSX.writeFile(wb, 'Matriz_de_treinamento_' + nomeEmp(empresa(E)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 40) + '.xlsx'); toast('Planilha com a data em que cada treinamento foi feito. Pode preencher e importar de volta.', 5000); } catch (x) { toast(x.message || 'Erro ao gerar a planilha', 5000); } finally { busy(false); }
}
const pdfMatriz = (E, cs, l) => { const cor = { 's-nc': '#f9d9d6', 's-ab': '#fdebcb', 's-ok': '#dff0e8', 's-na': '#f1f4f3' }; return pdfHtml(`<div class="cdoc">${CSS_DOC}<style>.cdoc .mt th,.cdoc .mt td{padding:4px 5px;font-size:7.8pt;text-align:center;line-height:1.25}.cdoc .mt th{font-size:7pt;text-transform:none}.cdoc .mt td:first-child,.cdoc .mt td:nth-child(2){text-align:left}</style>${cabDoc()}<h1>MATRIZ DE TREINAMENTO</h1><p>Situação em ${fmtD(hoje())}. Data de vencimento de cada treinamento; quando o curso não vence, data de realização.</p>
  <table class="mt"><thead><tr><th>Funcionário</th><th>Cargo</th>${cs.map(c => `<th>${esc(c.dados.nome)}</th>`).join('')}</tr></thead><tbody>${l.map(x => `<tr><td><b>${esc(x.p.nome)}</b></td><td>${esc(x.p.cargo)}</td>${x.cel.map(c => `<td style="${c.s ? 'background:' + cor[c.s[0]] : ''}">${!c.s ? '—' : c.x ? `<b>${fmtD(c.x.venc || c.x.data)}</b><br>${c.s[1]}` : c.s[1]}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`, 'Matriz_de_treinamento_' + nomeEmp(empresa(E)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 40) + '.pdf', true); };

/* ---------- telas ---------- */
let TRV = { emp: '', aba: 'turma', st: 'Em andamento', q: '', f: 'todos', k: '' };
/* Dentro da empresa: matriz e validades dos funcionários dela. Turmas, cursos e instrutores são do módulo geral, no menu Treinamentos */
function trTela(emp, aba) {
  if (!perm().trei) return toast('Atualize o servidor (Código.gs) para usar os treinamentos.', 5000);
  if (typeof emp === 'string') { if (emp !== TRV.emp) TRV.q = ''; TRV.emp = emp; } if (aba) TRV.aba = aba;
  const E = TRV.emp, abas = E ? (cfgTr(E).modo !== 'curso' ? [['mat', 'Matriz']] : []).concat([['val', 'Validades']]) : [['turma', 'Turmas']].concat(edTr() ? [['curso', 'Cursos'], ['instr', 'Instrutores']] : [], [['camp', 'Campanhas'], ['val', 'Vencimentos por empresa']], edTr() ? [['rel', 'Relatórios']] : []); if (!abas.some(x => x[0] === TRV.aba)) TRV.aba = abas[0][0];
  VIEW = trTela; SUJO = false; if (E) modAt('treinamento'); else menu('cap'); $('#empTopo').textContent = E ? nomeEmp(empresa(E)) : 'Treinamentos';
  $('#view').innerHTML = (E ? topo('Treinamentos da empresa') : `<div class="cab"><div><small>Da proposta ao certificado</small><h1>Treinamentos</h1></div>${edTr() ? '<button class="pri" id="trN">+ Nova turma</button>' : ''}</div>`) + `<div class="abas">${abas.map(([k, t]) => `<button class="${TRV.aba === k ? 'on' : ''}" data-ta="${k}">${t}</button>`).join('')}</div><div id="trC"></div>`;
  if (E) ligaVolta(); if ($('#trN')) $('#trN').onclick = () => trNova('');
  $$('[data-ta]').forEach(b => b.onclick = () => trTela(undefined, b.dataset.ta)); ({ turma: trTurmas, mat: trMatriz, val: E ? trValEmp : trValGeral, curso: trCursos, instr: trInstr, rel: trRelat, camp: trCamp })[TRV.aba](); window.scrollTo(0, 0);
}
function trTurmas() {
  const E = TRV.emp, l = trRegs('turma', E).filter(r => empresa(r.empresa) && (TRV.st === 'todas' || r.dados.status === TRV.st) && (!TRV.tq || norm([nomeEmp(empresa(r.empresa)), r.dados.curso].concat((r.dados.participantes || []).map(p => p.nome)).join(' ')).includes(norm(TRV.tq)))).sort((a, b) => TRV.st === 'Em andamento' ? (a.dados.data || a.dados.sug || '9').localeCompare(b.dados.data || b.dados.sug || '9') : (b.dados.data || '').localeCompare(a.dados.data || ''));
  $('#trC').innerHTML = `<div class="toolbar"><input id="trQ" placeholder="Buscar por empresa, curso ou participante…" value="${esc(TRV.tq || '')}"><select id="trS" aria-label="Situação">${['Em andamento', 'Concluída', 'Cancelada', 'todas'].map(x => `<option value="${x}" ${TRV.st === x ? 'selected' : ''}>${x === 'todas' ? 'Todas as situações' : x}</option>`).join('')}</select></div>
   ${l.length ? l.map(r => { const d = r.dados, a = acaoTr(r); return `<button class="tile solto" data-t="${esc(r.id)}"><div class="ic"><em class="i i-cap"></em></div><div><b>${esc(d.curso)}${E ? '' : ' · ' + esc(nomeEmp(empresa(r.empresa)))}</b><span>${d.data ? fmtD(d.data) + (d.hora ? ' às ' + d.hora : '') : 'Data a confirmar'} · ${esc(nomeInstr(d))}${(d.participantes || []).length ? ` · ${d.participantes.length} participante(s)` : ''}${r._pendente ? ' · aguardando envio' : ''}</span>${a ? `<span><b class="prox">${esc(a.nome)}</b></span>` : ''}
     <div class="cbar">${etapasTr(d).map(x => `<i class="${x.fim ? 'ok' : a && x.k === a.k ? 'and' : ''}"></i>`).join('')}</div></div>${a ? `<span class="tag ${a.cor}">${esc(a.txt)}</span>` : `<span class="tag ${d.status === 'Concluída' ? 's-ok' : 's-na'}">${esc(d.status)}</span>`}${SETA}</button>`; }).join('') : '<div class="empty">Nenhuma turma neste filtro.</div>'}`;
  $('#trQ').oninput = e => { TRV.tq = e.target.value; const p = e.target.selectionStart; trTurmas(); $('#trQ').focus(); $('#trQ').setSelectionRange(p, p); };
  $('#trS').onchange = e => { TRV.st = e.target.value; trTurmas(); }; $$('#trC [data-t]').forEach(b => b.onclick = () => trVer(b.dataset.t));
}
const opCurso = s => '<option value="">Escolha</option>' + cursos().map(c => `<option value="${esc(c.id)}" ${c.id === s ? 'selected' : ''}>${esc(c.dados.nome)}</option>`).join('');
const opInstr = s => '<option value="">Escolha</option>' + instrutores().map(c => `<option value="${esc(c.id)}" ${c.id === s ? 'selected' : ''}>${esc(c.dados.nome)}</option>`).join('');
const dadosCurso = id => { const c = curso(id).dados; return { cursoId: id, curso: c.nome, meses: c.meses === '' || c.meses == null ? '' : +c.meses, carga: String(c.carga || '') }; };
function trNova(emp) {
  if (!instrutores().length) { TRV.emp = ''; trTela('', 'instr'); return toast('Cadastre primeiro o instrutor. É só uma vez.', 5000); }
  let e = emp || '';
  dialogo(`<h3 style="margin-top:0">Nova turma</h3><div class="in2"><div class="f"><label>Empresa *</label><div id="nEc"></div><input id="nEq" placeholder="Buscar empresa…" autocomplete="off"><div id="nEr"></div></div>
    <div class="f"><label>Treinamento *</label><select id="nC">${opCurso()}</select><span class="hint">Não está na lista? Cadastre em Treinamentos › Cursos.</span></div>
    <div class="f"><label>Instrutor indicado *</label><select id="nI">${opInstr(instrutores().length === 1 ? instrutores()[0].id : '')}</select></div>
    <div class="f" style="margin-bottom:0"><label>Período do treinamento</label></div><div class="duo"><div class="f"><label for="nD">Data de início</label><input type="date" id="nD"></div><div class="f"><label for="nT">Data de término</label><input type="date" id="nT"></div></div>
    <div class="f"><label>Observação</label><textarea id="nO" style="min-height:60px" placeholder="Ex.: nº da proposta, contato do cliente, nº de participantes"></textarea></div></div>
   <div class="dlgbar"><button id="nF">Cancelar</button><button class="pri" id="nS">Criar</button></div>`, fim => {
    const chip = () => { $('#nEc').innerHTML = e ? `<span class="chip">${esc(nomeEmp(empresa(e)))}</span>` : ''; }; chip(); buscaEmpresa('#nEq', '#nEr', id => { e = id; chip(); }); $('#nF').onclick = () => fim();
    $('#nS').onclick = async () => { const c = $('#nC').value, i = $('#nI').value; if (!e) return toast('Escolha a empresa.'); if (!c) return toast('Escolha o treinamento.'); if (!i) return toast('Escolha o instrutor.');
      const ini = $('#nD').value, ter = $('#nT').value; if (ter && !ini) return toast('Informe a data de início.'); if (ter && ter < ini) return toast('O término não pode ser antes do início.');
      const r = await salvarRegistro('treinamento', null, $('#nD').value || hoje(), Object.assign({ k: 'turma', status: 'Em andamento', propostaEm: hoje(), sug: ini, sugFim: ter === ini ? '' : ter, obs: $('#nO').value.trim(), instrutor: i, instrutorNome: instrutores().find(x => x.id === i).dados.nome, data: '', dataFim: '', hora: '', local: '', cidade: '', confirmadaEm: '', pedidoEm: '', partOkEm: '', participantes: [], listaEm: '', presOkEm: '', certEm: '', certAntes: false, sol: '' }, dadosCurso(c)), e); fim(); toast('Turma criada. A secretária recebe o aviso no mural.', 4000); trVer(r.id); };
  });
}
function trVer(id) {
  const r = S.registros.find(x => x.id === id && !x.excluido); if (!r) return trTela();
  if (S.empresaId !== r.empresa) { S.empresaId = r.empresa; kv.set('empresa', r.empresa); }
  VIEW = () => trVer(id); SUJO = false; if (TRV.emp) modAt('treinamento'); else menu('cap'); $('#empTopo').textContent = nomeEmp(empresa(r.empresa));
  const d = r.dados, on = d.status !== 'Cancelada' && edTr(), et = etapasTr(d), a = acaoTr(r), ps = d.participantes || [], sol = S.registros.find(x => x.id === d.sol && !x.excluido), pr = ps.filter(p => p.ok), aus = ps.filter(p => !p.ok);
  if (TRV.id !== id) { TRV.id = id; TRV.k = TRV.ir || (a ? a.k : ''); } TRV.ir = '';
  const corpo = {
    data: d.confirmadaEm ? `<p><b>${fmtD(d.data)}${d.dataFim && d.dataFim !== d.data ? ' a ' + fmtD(d.dataFim) : ''}${d.hora ? ' às ' + esc(d.hora) : ''}</b> · ${esc(nomeInstr(d))} · ${esc(d.carga)} horas${d.local ? ' · ' + esc(d.local) : ''}</p><p class="hint">Confirmada por ${esc(d.confirmadaPor)} em ${fmtD(d.confirmadaEm)}${sol ? ` · cronograma: ${esc({ Pendente: 'aguardando o administrador alocar', Alocada: 'alocada', Recusada: 'recusada pelo administrador' }[stSol(sol)] || stSol(sol))}` : ''}</p>${on ? '<div class="cbtns"><button data-ac="data">Alterar</button></div>' : ''}`
      : `<p>Instrutor indicado: <b>${esc(nomeInstr(d))}</b>${d.sug ? ` · período previsto: <b>${fmtD(d.sug)}${d.sugFim ? ' a ' + fmtD(d.sugFim) : ''}</b>` : ''}</p>${on ? '<div class="cbtns"><button class="pri" data-ac="data">Confirmar data e instrutor</button></div>' : ''}`,
    part: `<p>${ps.length ? `<b>${ps.length} participante(s)</b>${ps.some(p => soDig(p.cpf).length !== 11) ? ` · <span class="tag s-ab">${ps.filter(p => soDig(p.cpf).length !== 11).length} sem CPF completo</span>` : ''}` : 'Ainda sem participantes.'}${d.pedidoEm ? ` <span class="hint">Pedida ao cliente em ${fmtD(d.pedidoEm)}.</span>` : ''}</p>${on ? `<div class="cbtns">${d.partOkEm ? '' : `<button ${d.pedidoEm ? '' : 'class="pri"'} data-ac="pede">${d.pedidoEm ? 'Pedir de novo' : 'Pedir ao cliente'}</button>`}<button ${d.pedidoEm && !d.partOkEm ? 'class="pri"' : ''} data-ac="part">${ps.length ? 'Ver ou alterar a lista' : 'Lançar participantes'}</button></div>` : ps.length ? `<p class="hint">${ps.map(p => esc(p.nome)).join(', ')}</p>` : ''}`,
    lista: `${blocoQual(d, on, 1)}<p class="hint">${d.listaEm ? `Emitida em ${fmtD(d.listaEm)}. ` : ''}Traz os participantes, linhas em branco para inclusões, o conteúdo programático e a assinatura do instrutor.</p>${on ? `<div class="cbtns"><button ${d.listaEm ? '' : 'class="pri"'} data-ac="lista">${d.listaEm ? 'Emitir de novo' : 'Emitir lista de presença'}</button></div>` : ''}`,
    pres: d.presOkEm ? `<p><b>${pr.length} presente(s)</b>${aus.length ? ` · ausente(s): ${aus.map(p => esc(p.nome)).join(', ')}` : ''}</p><p class="hint">Confirmado por ${esc(d.presPor)} em ${fmtD(d.presOkEm)}. Já está no controle de validade${vencTr(d) ? `, com vencimento em ${fmtD(vencTr(d))}` : ''}.</p>${on ? '<div class="cbtns"><button data-ac="pres">Corrigir presenças</button></div>' : ''}` : `<p class="hint">Depois do treinamento, marque quem esteve presente conforme a lista assinada.</p>${on ? '<div class="cbtns"><button class="pri" data-ac="pres">Confirmar presenças</button></div>' : ''}`,
    anexo: `<p class="hint">Digitalize ou fotografe a lista assinada e guarde aqui. Guarde aqui também o protocolo de entrega assinado. Os arquivos ficam no Drive e podem ser vistos a qualquer momento.</p>${blocoAnx(d.anexos, on)}${on ? '<label class="btn ' + ((d.anexos || []).length ? '' : 'pri-o') + '"><em class="i i-clipe"></em> Anexar arquivo<input type="file" id="xA" accept=".pdf,.jpg,.jpeg,.png" multiple hidden></label>' : ''}`,
    cert: `${blocoQual(d, on, 2)}${on ? `<label class="lbl">Mostrar no certificado, dos treinandos</label>${ckDocs(docTurma(d), 'z')}<label class="lbl">Mostrar no certificado, do instrutor (${esc(nomeInstr(d))})</label>${ckDocs(docInsTurma(d, insTurma(d)), 'z', 'i')}${faltaDoc(docInsTurma(d, insTurma(d)), insTurma(d))}` : ''}${d.certEm ? `<p>Emitidos em <b>${fmtD(d.certEm)}</b>${d.certAntes ? ', antes da confirmação das presenças' : ''}.</p>` : ''}${d.certAntes && d.presOkEm && aus.length ? `<div class="aviso">Certificados foram emitidos antes do treinamento. Inutilize os de quem faltou: <b>${aus.map(p => esc(p.nome)).join(', ')}</b>.</div>` : ''}<p class="hint">${d.presOkEm ? 'Saem só os de quem esteve presente.' : 'Você pode emitir agora, junto com a lista, para todos os inscritos. Quem faltar fica fora do controle de validade.'}</p>${on ? `<div class="cbtns"><button ${d.presOkEm && !d.certEm ? 'class="pri"' : ''} data-ac="cert">${d.certEm ? 'Emitir de novo com o cadastro atual' : d.presOkEm ? 'Emitir certificados dos presentes' : 'Emitir antes, para todos os inscritos'}</button></div>` : ''}${d.certEm && d.presOkEm && edTr() ? `<div class="grp" style="margin:18px 0 6px;font-size:15px">Protocolo de entrega</div><p class="hint">Mini relatório do curso e lista dos treinados, para a empresa assinar o recebimento.${d.protEm ? ` Emitido em ${fmtD(d.protEm)}.` : ''} Depois de assinado, guarde em "Lista assinada".</p><div class="cbtns"><button ${d.protEm ? '' : 'class="pri"'} data-ac="prot">${d.protEm ? 'Emitir protocolo de novo' : 'Emitir protocolo de entrega'}</button></div>` : ''}${d.certEm && edTr() ? `<div class="grp" style="margin:18px 0 6px;font-size:15px">Reimprimir</div><p class="hint">Sai igual ao que foi emitido, com o mesmo texto e conteúdo. <a href="#" id="xT">Reimprimir todos</a></p>${(d.presOkEm ? pr : ps).map(p => `<div class="lrei"><span>${esc(p.nome)}</span><button class="sm" data-rei="${ps.indexOf(p)}">Reimprimir</button></div>`).join('')}` : ''}` };
  $('#view').innerHTML = `<div class="ttl"><button id="bVolta"><em class="i i-volta"></em> Voltar</button><h2>${esc(d.curso)}</h2>${d.status !== 'Em andamento' ? `<span class="tag ${d.status === 'Concluída' ? 's-ok' : 's-na'}">${esc(d.status)}</span>` : ''}</div>
   <p class="hint" style="margin-top:-8px">${esc(nomeEmp(empresa(r.empresa)))} · turma criada em ${fmtD(d.propostaEm)}${d.obs ? ' · ' + esc(d.obs) : ''}</p>
   ${et.map((x, i) => `<details class="sec cet" data-ek="${x.k}" ${TRV.k === x.k ? 'open' : ''}><summary><span class="cnum ${x.fim ? 'ok' : a && a.k === x.k ? 'and' : ''}">${x.fim ? '✓' : i + 1}</span><b>${x.nome}</b>${x.fim ? `<span class="tag s-ok">Feito em ${fmtD(x.fim).slice(0, 5)}</span>` : a && a.k === x.k ? `<span class="tag ${a.cor}">${esc(a.txt)}</span>` : `<span class="tag s-na">${x.k === 'lista' && d.presOkEm ? 'Não emitida pelo portal' : 'A fazer'}</span>`}</summary><div class="tcorpo">${corpo[x.k]}</div></details>`).join('')}
   <div class="toolbar">${d.presOkEm ? '<button id="xV">Ver controle de validade</button>' : ''}<div class="sp"></div>${edTr() ? (d.status === 'Cancelada' ? '<button id="xR">Reabrir turma</button>' : d.presOkEm ? '' : '<button class="dan" id="xC">Cancelar turma</button>') : ''}${isAdm() || (edTr() && S.versaoServ >= 43) ? '<button class="dan" id="xD">Excluir</button>' : ''}</div>`;
  ligaVolta(() => trTela()); window.scrollTo(0, 0); $$('details[data-ek]').forEach(x => x.addEventListener('toggle', () => { if (x.open) TRV.k = x.dataset.ek; }));
  const grava = async (muda, msg, prox) => { const n = JSON.parse(JSON.stringify(S.registros.find(x => x.id === id).dados)); muda(n); if (n.status !== 'Cancelada') n.status = n.presOkEm && n.certEm && (n.anexos || []).length ? 'Concluída' : 'Em andamento'; const y = window.scrollY; await salvarRegistro('treinamento', id, n.data || n.sug || n.propostaEm, n); if (msg) toast(msg, 4000); if (prox) TRV.k = prox; trVer(id); window.scrollTo(0, y); };
  const AC = {
    data: () => trData(r, grava), part: () => trPart(id), pede: () => trPede(r, grava),
    lista: async () => { if (!d.confirmadaEm) return toast('Confirme primeiro a data e o instrutor.'); if (!ps.length && !(await confirma('Ainda não há participantes. Emitir a lista em branco?', 'Emitir'))) return; if (await pdfLista(r) && !d.listaEm) grava(n => { n.listaEm = hoje(); }, '', d.certEm || d.presOkEm ? '' : 'pres'); },
    pres: () => trPres(r, grava),
    prot: async () => { if (await pdfProt(r)) grava(n => { n.protEm = hoje(); }); },
    cert: async () => { if (!d.confirmadaEm) return toast('Confirme primeiro a data e o instrutor.'); const quem = d.presOkEm ? pr : ps; if (!quem.length) return toast(d.presOkEm ? 'Nenhum presente confirmado.' : 'Lance primeiro os participantes.'); const sc = docTurma(d).cpf ? quem.filter(p => soDig(p.cpf).length !== 11).length : 0;
      const av = [d.presOkEm ? '' : 'As presenças ainda não foram confirmadas: saem certificados de todos os inscritos.', sc ? `${sc} participante(s) sem CPF completo.` : ''].filter(Boolean); if (av.length && !(await confirma(av.join(' ') + ' Emitir assim mesmo?', 'Emitir'))) return;
      const as = await assCert(r); if (as === null) return;
      if (await pdfCert(r, quem, as)) grava(n => { if (!n.certEm || n.presOkEm) { n.certAntes = !n.presOkEm; } n.certEm = hoje(); n.certPor = S.user.nome; n.snap = fotoCert(r); n.snap.rt.ass = pdfCert.rt; }); } };
  $$('[data-ac]').forEach(b => b.onclick = () => AC[b.dataset.ac]());
  $$('[data-td]').forEach(x => x.onchange = () => grava(n => { n[x.dataset.td] = x.checked; }, 'Alterado nesta turma'));
  $$('[data-qt]').forEach(x => x.onchange = () => grava(n => { n[x.dataset.qt] = x.value; }, 'Qualificação trocada nesta turma'));
  $$('[data-rei]').forEach(b => b.onclick = () => reimprime(r, [ps[+b.dataset.rei]])); if ($('#xT')) $('#xT').onclick = e => { e.preventDefault(); reimprime(r, d.presOkEm ? pr : ps); }; ligaAnx();
  $$('[data-xr]').forEach(b => b.onclick = async () => { if (await confirma('Retirar este arquivo da turma? Ele continua no Drive.', 'Retirar')) grava(n => { n.anexos.splice(+b.dataset.xr, 1); }, 'Arquivo retirado'); });
  if ($('#xA')) $('#xA').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return; if (!navigator.onLine) return toast('Para anexar arquivos é preciso estar conectado.', 5000); if (fs.some(f => f.size > 10e6)) return toast('Cada arquivo precisa ter até 10 MB.', 5000); if (r._pendente) { await sincronizar(); await esperarSync(); }
    const ok = []; for (const f of fs) { try { const x = await call('Enviando arquivo…', 'anexar', S.token, { turma: id, nome: f.name, b64: await lerB64(f) }); ok.push({ chave: x.chave, nome: x.nome, por: S.user.nome, em: hoje() }); } catch (x) { break; } } if (ok.length) grava(n => { n.anexos = (n.anexos || []).concat(ok); }, ok.length > 1 ? 'Arquivos anexados' : 'Lista anexada'); };
  if ($('#xV')) $('#xV').onclick = () => trTela(r.empresa, 'val');
  if ($('#xC')) $('#xC').onclick = async () => { if (await confirma('Cancelar esta turma?', 'Cancelar turma')) grava(n => { n.status = 'Cancelada'; }, 'Turma cancelada'); };
  if ($('#xR')) $('#xR').onclick = () => grava(n => { n.status = 'Em andamento'; }, 'Turma reaberta');
  if ($('#xD')) $('#xD').onclick = async () => { if (!(await confirma(`Excluir a turma de “${d.curso}”, da empresa ${nomeEmp(empresa(r.empresa))}? Os participantes saem do controle de validade.${d.certEm ? ' Os certificados já emitidos não poderão mais ser reimpressos pelo portal.' : ''}`, 'Excluir'))) return; await excluirRegistro(r); toast('Turma excluída'); trTela(); };
}
/* arquivos da turma: imagem aparece na tela; PDF abre em outra aba */
const blocoAnx = (l, on) => (l || []).map((f, i) => `<div class="tax" style="max-width:520px"><button class="lnk" data-xb="${esc(f.chave)}" data-nm="${esc(f.nome)}"><em class="i i-doc"></em> ${esc(f.nome)}</button><span>${esc(f.por)} · ${fmtD(f.em)}</span>${on ? `<button class="lnk dan" data-xr="${i}" aria-label="Retirar arquivo">✕</button>` : ''}</div>`).join('');
const ligaAnx = () => $$('[data-xb]').forEach(b => b.onclick = () => verArquivo(b.dataset.xb, b.dataset.nm));
async function verArquivo(chave, nome) {
  if (!navigator.onLine) return toast('Para abrir o arquivo é preciso estar conectado.'); let f; try { f = await call('Abrindo…', 'baixarAnexo', S.token, chave); } catch (e) { return; }
  const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.b64), x => x.charCodeAt(0))], { type: f.mime }));
  await dialogo(`<h3 style="margin-top:0;overflow-wrap:anywhere">${esc(nome)}</h3>${/^image/.test(f.mime) ? `<img src="${u}" alt="${esc(nome)}" style="max-width:100%;border-radius:8px">` : '<p>O arquivo está pronto para abrir ou baixar.</p>'}<div class="dlgbar"><button id="aX">Fechar</button><a class="btn" href="${u}" download="${esc(nome)}">Baixar</a><a class="btn pri-o" href="${u}" target="_blank" rel="noopener">Abrir</a></div>`, fim => { $('#aX').onclick = () => fim(); }); setTimeout(() => URL.revokeObjectURL(u), 60000);
}
/* guarda o que saiu no certificado, para a reimpressão ser igual mesmo que o cadastro mude depois */
/* responsável técnico das listas de presença e dos certificados. Qualificação e registro vêm do cadastro dele, na aba Instrutores */
const RESP_TEC = 'Romel Jorge Lima Dias';
const regRT = () => instrutores().find(x => mesmoNome(x.dados.nome, RESP_TEC));
/* cada pessoa pode ter várias qualificações: quals [{ id, q, reg }]. A primeira é a principal; cipaQ é a que vale no treinamento da CIPA.
   O curso diz qual o responsável técnico usa (rtQ) e a turma pode trocar (rtQ e insQ). qualif e reg repetem a principal, para os cadastros antigos */
const qualsDe = d => (d.quals || []).length ? d.quals : d.qualif || d.reg ? [{ id: 'q1', q: d.qualif || '', reg: d.reg || '' }] : [];
const comQual = (d, id) => { const l = qualsDe(d), x = l.find(y => y.id === id) || l[0] || {}; return Object.assign({}, d, { qualif: x.q || '', reg: x.reg || '' }); };
const nomeQual = x => [x.q, x.reg && 'Registro: ' + x.reg].filter(Boolean).join(' – ');
/* RG e CPF só saem no certificado se a pessoa quiser (verRg, verCpf). Sem escolha feita: instrutor mostra, como sempre foi; responsável técnico não */
const verDoc = (d, k) => typeof d[k] === 'boolean' ? d[k] : !mesmoNome(d.nome, RESP_TEC);
const docsCert = d => ({ rg: d.rg && verDoc(d, 'verRg') ? d.rg : '', cpf: d.cpf && verDoc(d, 'verCpf') ? d.cpf : '' });
/* treinandos: o curso diz se RG e CPF saem no certificado (tRg, tCpf) e a turma pode trocar. Sem escolha, saem, como sempre foi */
const docTurma = d => { const c = (curso(d.cursoId) || { dados: {} }).dados, v = k => typeof d[k] === 'boolean' ? d[k] : c[k] !== false; return { rg: v('tRg'), cpf: v('tCpf') }; };
/* instrutor: a turma decide (iRg, iCpf); senão o curso (iDoc: 'rgcpf', 'rg', 'cpf' ou 'nao'); sem escolha, vale o cadastro da pessoa */
const IDOC = [['', 'Seguir o cadastro do instrutor'], ['rgcpf', 'Mostrar RG e CPF'], ['rg', 'Mostrar só o RG'], ['cpf', 'Mostrar só o CPF'], ['nao', 'Não mostrar']];
const docInsTurma = (d, i) => { const o = (curso(d.cursoId) || { dados: {} }).dados.iDoc || '', v = (k, t, c) => typeof d[k] === 'boolean' ? d[k] : o ? o.includes(t) : verDoc(i, c); return { rg: v('iRg', 'rg', 'verRg'), cpf: v('iCpf', 'cpf', 'verCpf') }; };
const faltaDoc = (v, i) => { const l = [v.rg && !i.rg && 'RG', v.cpf && !i.cpf && 'CPF'].filter(Boolean); return l.length ? `<div class="aviso">Falta o ${l.join(' e o ')} no cadastro de <b>${esc(i.nome || 'instrutor')}</b>. Preencha em Treinamentos › Instrutores, senão não sai no certificado.</div>` : ''; };
const ckDocs = (v, pre, q = 't') => `<div class="cbtns" style="gap:18px;margin:4px 0 10px">${[[q + 'Rg', 'RG', v.rg], [q + 'Cpf', 'CPF', v.cpf]].map(([k, t, on]) => `<label style="display:flex;gap:7px;align-items:center"><input type="checkbox" id="${pre + k}" data-td="${k}" style="width:auto" ${on ? 'checked' : ''}> ${t}</label>`).join('')}</div>`;
const linDoc = x => [x.rg && 'RG ' + x.rg, x.cpf && 'CPF ' + x.cpf].filter(Boolean).join(' · ');
const respTec = id => { const d = (regRT() || { dados: {} }).dados, x = comQual(d, id === 'cipa' ? d.cipaQ : id); return Object.assign({ nome: RESP_TEC, qualif: x.qualif, reg: x.reg }, docsCert(Object.assign({}, d, { nome: RESP_TEC }))); };
const rtQTurma = d => d.rtQ || (curso(d.cursoId) || { dados: {} }).dados.rtQ || '';
const insTurma = d => comQual((instrutores().find(x => x.id === d.instrutor) || { dados: { nome: d.instrutorNome } }).dados, d.insQ);
const opQual = (l, id) => l.map((x, i) => `<option value="${esc(x.id)}" ${x.id === id || (!i && !l.some(y => y.id === id)) ? 'selected' : ''}>${esc(nomeQual(x))}</option>`).join('');
/* na turma: mostra o que vai sair na lista e no certificado; quem emite troca só nesta turma */
function blocoQual(d, on, k) {
  const um = (tit, l, id, c) => l.length > 1 && on ? `<div class="f"><label for="${c}${k}">${tit}</label><select id="${c}${k}" data-qt="${c}">${opQual(l, id)}</select></div>` : '';
  const a = um('Qualificação do responsável técnico', qualsDe((regRT() || { dados: {} }).dados), rtQTurma(d), 'rtQ'), i = instrutores().find(x => x.id === d.instrutor), b = i && i !== regRT() ? um('Qualificação do instrutor', qualsDe(i.dados), d.insQ, 'insQ') : '';
  return a || b ? `<div class="duo" style="max-width:820px">${a}${b}</div><p class="hint" style="margin-top:6px">A troca vale só para esta turma, na lista e no certificado.</p>` : '';
}
/* qualificação e registro em linhas, sem repetir o que já está nas linhas livres do certificado */
const credInstr = (i, ja = '') => { const tem = norm(ja), n = t => norm(String(t)).replace(/\s+/g, ' ').trim(); return [i.qualif && !tem.includes(n(i.qualif)) && i.qualif.split('\n').join(' '), i.reg && !(tem + n(i.qualif || '')).includes(n(i.reg)) && 'Registro: ' + i.reg].filter(Boolean); };
const txtInstr = (nome, i) => [nome].concat(credInstr(i)).filter(Boolean).join(' – ');
const fotoCert = r => { const c = (curso(r.dados.cursoId) || { dados: {} }).dados, i = mesmoNome(insTurma(r.dados).nome, RESP_TEC) ? insTurma(Object.assign({}, r.dados, { insQ: rtQTurma(r.dados) })) : insTurma(r.dados); return { c: { nome: c.nome || r.dados.curso, texto: c.texto || 'concluiu o treinamento de', nomeCert: c.nomeCert || '', blocos: c.blocos || [] }, ins: { nome: i.nome, papel: i.papel || '', rg: (docInsTurma(r.dados, i).rg && i.rg) || '', cpf: (docInsTurma(r.dados, i).cpf && i.cpf) || '', qualif: i.qualif || '', reg: i.reg || '' }, rt: respTec(rtQTurma(r.dados)), td: docTurma(r.dados), semLocal: true, venc: vencTr(r.dados) }; };
async function reimprime(r, quem) { const as = await assCert(r); if (as !== null) await pdfCert(r, quem, as, true); }
function trData(r, grava) {
  const d = r.dados, sol = S.registros.find(x => x.id === d.sol && !x.excluido), muda = sol && stSol(sol) === 'Pendente' && (isAdm() || sol.criadoPorId === S.user.id);
  dialogo(`<h3 style="margin-top:0">Data e instrutor</h3><div class="in2"><div class="duo"><div class="f"><label>Data *</label><input type="date" id="dD" value="${esc(d.data || d.sug)}"></div><div class="f"><label>Término (se tiver mais de um dia)</label><input type="date" id="dF" value="${esc(d.data ? d.dataFim : d.sugFim)}"></div></div>
    <div class="duo"><div class="f"><label>Horário *</label><input type="time" id="dH" value="${esc(d.hora)}"></div><div class="f"><label>Carga horária (horas) *</label><input id="dG" inputmode="decimal" value="${esc(d.carga)}"></div></div>
    <div class="f"><label>Instrutor *</label><select id="dI">${opInstr(d.instrutor)}</select></div><div class="f"><label>Local</label><input id="dL" value="${esc(d.local)}" placeholder="Ex.: Sala de Treinamento"></div><div class="f"><label>Cidade que sai no certificado *</label><input id="dC" value="${esc(d.cidade || 'Santo Antônio de Jesus – BA')}"></div>
    <div class="opts"><label><input type="checkbox" id="dS" ${!sol || muda ? 'checked' : ''}>${muda ? 'Atualizar o pedido no cronograma' : sol ? 'Enviar novo pedido para o cronograma' : 'Pedir ao administrador para alocar no cronograma'}</label></div></div>
   <div class="dlgbar"><button id="dX">Cancelar</button><button class="pri" id="dO">Confirmar</button></div>`, fim => {
    $('#dX').onclick = () => fim();
    $('#dO').onclick = async () => { const v = { data: $('#dD').value, dataFim: $('#dF').value, hora: $('#dH').value, carga: $('#dG').value.trim().replace(',', '.'), instrutor: $('#dI').value, local: $('#dL').value.trim(), cidade: $('#dC').value.trim() };
      if (!v.data || !v.hora) return toast('Informe a data e o horário.'); if (v.dataFim && v.dataFim < v.data) return toast('O término não pode ser antes do início.'); if (!(+v.carga > 0)) return toast('Informe a carga horária.'); if (!v.instrutor) return toast('Escolha o instrutor.'); if (!v.cidade) return toast('Informe a cidade.'); if (d.presOkEm && (v.dataFim || v.data) > hoje()) return toast('As presenças já foram confirmadas: a data não pode ser futura.', 5000);
      v.instrutorNome = instrutores().find(x => x.id === v.instrutor).dados.nome; if (v.dataFim === v.data) v.dataFim = ''; const pede = $('#dS').checked && v.data >= hoje(); fim(); let sid = d.sol;
      if (pede) { const obs = [`Instrutor: ${v.instrutorNome}`, v.local, v.dataFim ? 'até ' + fmtD(v.dataFim) : ''].filter(Boolean).join(' · '); sid = (await salvarRegistro('solicitacao', muda ? sol.id : null, v.data, Object.assign({}, muda ? sol.dados : { status: 'Pendente', visita: '', motivo: '' }, { tipo: 'Treinamento', detalhe: d.curso, data: v.data, hora: v.hora, diaTodo: +v.carga >= 8, obs }), r.empresa, true)).id; }
      const mudou = d.confirmadaEm && ['data', 'dataFim', 'instrutor', 'carga', 'cidade'].some(k => String(d[k] || '') !== String(v[k] || '')), refaz = mudou && (d.certEm || (d.listaEm && !d.presOkEm));
      grava(n => { if (mudou) { n.certEm = ''; n.certAntes = false; if (!n.presOkEm) n.listaEm = ''; } Object.assign(n, v, { sol: sid, confirmadaEm: n.confirmadaEm || hoje(), confirmadaPor: S.user.nome }); }, refaz ? 'Dados alterados. Emita de novo a lista e os certificados: os anteriores não valem mais.' : pede ? 'Data confirmada e pedido enviado para o cronograma' : 'Data confirmada', d.partOkEm ? '' : 'part'); };
  });
}
function trPede(r, grava) {
  const d = r.dados, msg = `Olá! Para o treinamento "${d.curso}"${d.data ? `, marcado para ${fmtD(d.data)}${d.hora ? ' às ' + d.hora : ''}` : ''}, na ${nomeEmp(empresa(r.empresa))}, precisamos da lista de participantes com: nome completo, CPF, RG e função de cada um. Pode ser em planilha do Excel. Obrigado!`;
  dialogo(`<h3 style="margin-top:0">Pedir a lista ao cliente</h3><div class="f"><label>Mensagem</label><textarea id="pM" rows="6">${esc(msg)}</textarea></div><div class="dlgbar"><button id="pX">Fechar</button><button id="pC">Copiar</button><button id="pW">WhatsApp</button><button class="pri" id="pO">Marcar como pedida</button></div>`, fim => {
    $('#pX').onclick = () => fim(); $('#pC').onclick = async () => { try { await navigator.clipboard.writeText($('#pM').value); toast('Mensagem copiada'); } catch (e) { $('#pM').select(); } };
    $('#pW').onclick = () => window.open('https://wa.me/?text=' + encodeURIComponent($('#pM').value), '_blank', 'noopener'); $('#pO').onclick = () => { fim(); grava(n => { n.pedidoEm = hoje(); }, 'Pedido registrado'); };
  });
}
const cpfVale = t => { const n = soDig(t); if (n.length !== 11 || /^(\d)\1+$/.test(n)) return false; const dv = q => { let s = 0; for (let i = 0; i < q; i++) s += n[i] * (q + 1 - i); return (s * 10 % 11) % 10; }; return dv(9) === +n[9] && dv(10) === +n[10]; };
/* lê uma linha colada do Excel/Word: acha CPF, RG, nome e função em qualquer ordem */
function lePessoas(txt) {
  const out = []; let cab = null;
  String(txt).split(/\r?\n/).forEach(l => {
    const cel = l.split(/\t|;/).length > 1 ? l.split(/\t|;/) : l.split(','), c = cel.map(x => x.trim()); if (!c.some(Boolean)) return;
    if (c.some(x => /^(nome( completo)?|colaborador(es)?|participantes?|funcion[aá]rios?)$/i.test(x.replace(/[:*]/g, '')))) { cab = {}; c.forEach((x, i) => { const n = norm(x); const k = /cpf/.test(n) ? 'cpf' : /^rg|identidade/.test(n) ? 'rg' : /func|cargo/.test(n) && !/funcionario/.test(n) ? 'funcao' : /nome|colaborador|participante|funcionario/.test(n) ? 'nome' : ''; if (k && !(k in cab)) cab[k] = i; }); return; }
    const p = { nome: '', cpf: '', rg: '', funcao: '' };
    if (cab && cab.nome !== undefined && c.length > 1) { Object.keys(cab).forEach(k => { p[k] = c[cab[k]] || ''; }); if (/^\d{9,10}$/.test(p.cpf) && cpfVale(p.cpf.padStart(11, '0'))) p.cpf = p.cpf.padStart(11, '0'); }
    else { c.forEach(x => { const n = soDig(x), num = n.length >= 5 && n.length >= x.replace(/[\s.\-\/]/g, '').length - 4; if (!p.cpf && n.length === 11 && num) p.cpf = x; else if (num) { if (!p.rg) p.rg = x; } else if (/[a-zA-ZÀ-ú]{2}/.test(x)) { if (!p.nome) p.nome = x.replace(/^\d+\s*[-.)º]*\s*/, ''); else if (!p.funcao) p.funcao = x; } }); }
    p.nome = p.nome.replace(/\s+/g, ' ').slice(0, 100); p.cpf = fmtCpf(p.cpf).slice(0, 20); p.rg = p.rg.slice(0, 25); p.funcao = p.funcao.slice(0, 80); if (p.nome) out.push(p);
  });
  return out;
}
const juntaPessoas = (l, novos) => { let n = 0; novos.forEach(p => { const a = l.find(x => (soDig(x.cpf).length === 11 && soDig(x.cpf) === soDig(p.cpf)) || (chNome(x.nome) === chNome(p.nome) && (!soDig(x.cpf) || !soDig(p.cpf)))); if (a) ['cpf', 'rg', 'funcao'].forEach(k => { if (!a[k]) a[k] = p[k]; }); else { l.push(Object.assign({}, p)); n++; } }); return n; };
async function planilhaPessoas(f) { await carregaXlsx(); const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' }); return lePessoas(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }).map(l => l.map(x => String(x).replace(/[\t\n;]/g, ' ')).join('\t')).join('\n')); }
function trPart(id) {
  const r = S.registros.find(x => x.id === id), d = r.dados, l = JSON.parse(JSON.stringify(d.participantes || [])), trava = !!d.presOkEm; VIEW = null; SUJO = false;
  const ja = new Map(); eventosTr(r.empresa).forEach(x => (x.dados.participantes || []).forEach(p => { const k = chNome(p.nome), a = ja.get(k) || {}; ja.set(k, { nome: p.nome, cpf: p.cpf || a.cpf || '', rg: p.rg || a.rg || '', funcao: p.funcao || a.funcao || '' }); })); baseTr(r.empresa).pessoas.forEach(p => { const k = chNome(p.nome), a = ja.get(k) || {}; if (baseTr(r.empresa).foraP(p)) ja.delete(k); else ja.set(k, { nome: p.nome, cpf: p.cpf || a.cpf || '', rg: a.rg || '', funcao: p.cargo || a.funcao || '' }); });
  $('#view').innerHTML = topo('Lista de participantes') + `<p class="hint" style="margin-top:-8px">${esc(d.curso)} · ${esc(nomeEmp(empresa(r.empresa)))}</p>${trava ? '<div class="aviso">As presenças já foram confirmadas. Quem veio sem estar na lista pode ser incluído aqui; depois use "Corrigir presenças" para marcar.</div>' : ''}
   <div class="sec"><h2>Incluir participantes</h2><div style="padding:8px 20px 20px"><div class="f"><label for="tC">Cole a lista do cliente (nome, CPF, RG e função), uma pessoa por linha</label><textarea id="tC" rows="4" placeholder="Pode copiar direto do Excel, do Word ou do WhatsApp"></textarea></div>
    <div class="cbtns" style="margin-top:10px"><button class="pri" id="tA">Incluir</button><label class="btn">Importar planilha<input type="file" id="tX" accept=".xlsx,.xls,.csv" hidden></label>${ja.size ? `<button id="tJ">Escolher do controle da empresa (${ja.size})</button>` : ''}</div></div></div>
   <div class="grp" id="tQ"></div><div id="tL"></div><div class="formbar"><div style="flex:1"></div><button id="tV">Voltar</button><button class="pri" id="tS">Salvar lista</button></div>`;
  const pinta = () => { $('#tQ').textContent = `Participantes · ${l.length}`; $('#tL').innerHTML = l.length ? `<div class="sec tpart">${l.map((p, i) => `<div class="tpl"><b>${i + 1}</b><input data-p="${i}.nome" value="${esc(p.nome)}" placeholder="Nome completo" aria-label="Nome"><input data-p="${i}.cpf" value="${esc(p.cpf)}" placeholder="CPF" aria-label="CPF" inputmode="numeric" class="${p.cpf && !cpfVale(p.cpf) ? 'falta' : ''}"><input data-p="${i}.rg" value="${esc(p.rg)}" placeholder="RG" aria-label="RG"><input data-p="${i}.funcao" value="${esc(p.funcao)}" placeholder="Função" aria-label="Função"><button class="lnk dan" data-pr="${i}" aria-label="Retirar ${esc(p.nome)}">✕</button></div>`).join('')}</div>${l.some(p => p.cpf && !cpfVale(p.cpf)) ? '<p class="hint">CPF com borda vermelha: confira, o número não é válido.</p>' : ''}` : '<div class="empty">Nenhum participante ainda.</div>';
    $$('[data-p]').forEach(el => { el.oninput = () => { const [i, k] = el.dataset.p.split('.'); l[+i][k] = el.value; SUJO = true; }; if (/cpf$/.test(el.dataset.p)) el.onchange = () => { const i = +el.dataset.p.split('.')[0]; l[i].cpf = el.value = fmtCpf(el.value); el.classList.toggle('falta', !!el.value && !cpfVale(el.value)); }; }); $$('[data-pr]').forEach(b => b.onclick = () => { l.splice(+b.dataset.pr, 1); SUJO = true; pinta(); }); };
  const poe = ns => { if (!ns.length) return toast('Não encontrei nomes. Confira o que foi colado.'); ns.forEach(p => { const a = ja.get(chNome(p.nome)); if (a && (!soDig(p.cpf) || !soDig(a.cpf) || soDig(p.cpf) === soDig(a.cpf))) ['cpf', 'rg', 'funcao'].forEach(k => { if (!p[k]) p[k] = a[k]; }); }); const n = juntaPessoas(l, ns); SUJO = true; pinta(); toast(`${n} incluído(s)${ns.length - n ? `, ${ns.length - n} já estava(m) na lista` : ''}`); };
  pinta(); $('#tA').onclick = () => { poe(lePessoas($('#tC').value)); $('#tC').value = ''; };
  $('#tX').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; busy(true, 'Lendo planilha…'); try { poe(await planilhaPessoas(f)); } catch (x) { toast(x.message || 'Não foi possível ler a planilha.', 5000); } finally { busy(false); } };
  if ($('#tJ')) $('#tJ').onclick = () => { const op = [...ja.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), v = validTr(r.empresa); dialogo(`<h3 style="margin-top:0">Escolher do controle</h3><div class="tesc">${op.map((p, i) => { const x = v.find(y => y.cursoId === d.cursoId && y.pessoa && chNome(y.pessoa) === chNome(p.nome)), s = x && stTr(x); return `<label><input type="checkbox" value="${i}" ${s && [0, 1, 4].includes(s[2]) ? 'checked' : ''}><span>${esc(p.nome)}${p.funcao ? `<small>${esc(p.funcao)}</small>` : ''}</span>${s ? `<span class="tag ${s[0]}">${esc(s[1])}</span>` : ''}</label>`; }).join('')}</div><div class="dlgbar"><button id="jX">Cancelar</button><button class="pri" id="jO">Incluir marcados</button></div>`, fim => { $('#jX').onclick = () => fim(); $('#jO').onclick = () => { const s = $$('.tesc input:checked').map(x => op[+x.value]); fim(); if (s.length) poe(s); }; }); };
  const volta = () => trVer(id); ligaVolta(volta); $('#tV').onclick = () => sairTela(volta);
  $('#tS').onclick = async () => { l.forEach(p => { p.nome = p.nome.trim(); }); if (l.some(p => !p.nome)) return toast('Há participante sem nome.'); const n = JSON.parse(JSON.stringify(S.registros.find(x => x.id === id).dados)); if ($('#tC').value.trim()) return toast('Há nomes colados que ainda não foram incluídos. Toque em Incluir.', 5000);
    n.participantes = l; n.partOkEm = l.length ? n.partOkEm || hoje() : ''; await salvarRegistro('treinamento', id, r.data, n); SUJO = false; TRV.k = !l.length ? 'part' : n.listaEm ? 'pres' : 'lista'; toast('Lista salva'); volta(); };
  window.scrollTo(0, 0);
}
async function trPres(r, grava) {
  const d = r.dados, ps = d.participantes || []; if (!d.confirmadaEm) return toast('Confirme primeiro a data e o instrutor.'); if (!ps.length) return toast('Lance primeiro os participantes.');
  if (fimTr(d) > hoje()) return toast(`O treinamento termina em ${fmtD(fimTr(d))}. Confirme as presenças depois.`, 5000);
  dialogo(`<h3 style="margin-top:0">Quem esteve presente?</h3><p class="hint">Marque conforme a lista assinada. <a href="#" id="qT">Marcar todos</a></p><div class="tesc">${ps.map((p, i) => `<label><input type="checkbox" value="${i}" ${p.ok ? 'checked' : ''}><span>${esc(p.nome)}${p.funcao ? `<small>${esc(p.funcao)}</small>` : ''}</span></label>`).join('')}</div><p id="qN" class="hint"></p><p class="hint">Veio alguém que não estava na lista? Inclua antes em "Lista de participantes".</p><div class="dlgbar"><button id="qX">Cancelar</button><button class="pri" id="qO">Confirmar presenças</button></div>`, fim => {
    const c = () => $$('.tesc input'), conta = () => { $('#qN').textContent = `${c().filter(x => x.checked).length} de ${ps.length} presente(s)`; }; c().forEach(x => x.onchange = conta); conta(); $('#qT').onclick = e => { e.preventDefault(); c().forEach(x => x.checked = true); conta(); }; $('#qX').onclick = () => fim();
    $('#qO').onclick = () => { const m = c().map(x => x.checked); if (!m.some(Boolean)) return toast('Marque pelo menos um presente. Se o treinamento não aconteceu, cancele a turma ou mude a data.', 6000); fim(); grava(n => { n.participantes.forEach((p, i) => { p.ok = !!m[i]; }); n.presOkEm = hoje(); n.presPor = S.user.nome; }, 'Presenças confirmadas. Já estão no controle de validade.', 'cert'); };
  });
}

/* ---------- validades ---------- */
function trValGeral() {
  const l = resumoTr(), sm = k => l.reduce((n, x) => n + x[k], 0);
  $('#trC').innerHTML = `<div class="cards"><div class="card"><b>${l.length}</b><span>Empresas</span></div><div class="card ${sm('venc') ? 'alert' : ''}"><b>${sm('venc')}</b><span>Vencidos</span></div><div class="card"><b>${sm('prox')}</b><span>Vencem em até ${DIAS_AVISO} dias</span></div></div>
   <div class="f" style="max-width:420px;margin-bottom:16px"><label for="vQ">Abrir o controle de uma empresa</label><input id="vQ" placeholder="Buscar empresa…" autocomplete="off"><div id="vR"></div></div>
   ${l.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Empresa</th><th class="hide-m">Acompanhamento</th><th>Vencidos</th><th>A vencer</th><th class="hide-m">A fazer</th></tr></thead><tbody>${l.map(x => `<tr class="cl" data-e="${esc(x.id)}"><td><b>${esc(nomeEmp(empresa(x.id)))}</b></td><td class="hide-m">${cfgTr(x.id).modo === 'curso' ? 'Última data do curso' : 'Por funcionário'}</td><td>${x.venc ? `<span class="tag s-nc">${x.venc}</span>` : '0'}</td><td>${x.prox ? `<span class="tag s-ab">${x.prox}</span>` : '0'}</td><td class="hide-m">${x.falta}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nenhum treinamento registrado ainda.</div>'}`;
  const abre = async id => { await escolher(id, true); trTela(id, 'val'); }; buscaEmpresa('#vQ', '#vR', abre); $$('tr[data-e]').forEach(t => t.onclick = () => abre(t.dataset.e));
}
function trValEmp() {
  const E = TRV.emp, cfg = cfgTr(E), func = cfg.modo !== 'curso', v = validTr(E), fora = validTr(E, true), ed = edTrE(), q = norm(TRV.q);
  const l = v.filter(x => (TRV.f === 'todos' || String(stTr(x)[2]) === TRV.f) && (!q || norm([x.pessoa, x.funcao, x.curso].join(' ')).includes(q)));
  $('#trC').innerHTML = `<div class="f" style="margin-bottom:16px"><label>Como acompanhar esta empresa</label><div class="opts">${[['func', 'Por funcionário'], ['curso', 'Pela última data de cada curso']].map(([k, t]) => `<label><input type="radio" name="vM" value="${k}" ${cfg.modo === k ? 'checked' : ''} ${ed ? '' : 'disabled'}>${t}</label>`).join('')}</div></div>
   <div class="toolbar"><input id="vB" placeholder="Buscar${func ? ' por nome, função ou curso' : ' curso'}…" value="${esc(TRV.q)}"><select id="vF" aria-label="Situação">${[['todos', 'Todas as situações'], ['0', 'Vencidos'], ['1', `Vencem em até ${DIAS_AVISO} dias`], ['2', 'Em dia'], ['4', 'Obrigatórios a fazer'], ['3', 'Não vencem']].map(([k, t]) => `<option value="${k}" ${TRV.f === k ? 'selected' : ''}>${t}</option>`).join('')}</select><div class="sp"></div>${v.length ? '<button id="vP"><em class="i i-doc"></em> PDF</button>' : ''}${ed ? '<button id="vH">+ Treinamento já realizado</button>' : ''}</div>
   ${l.length ? `<div style="overflow:auto"><table class="list"><thead><tr>${func ? '<th>Funcionário</th>' : ''}<th>Treinamento</th><th class="hide-m">Realizado em</th><th>Vencimento</th><th>Situação</th></tr></thead><tbody>${l.map(x => { const s = stTr(x); return `<tr class="cl" data-x="${v.indexOf(x)}">${func ? `<td><b>${esc(x.pessoa)}</b>${x.funcao ? `<br><span class="hint">${esc(x.funcao)}</span>` : ''}</td>` : ''}<td>${func ? esc(x.curso) : `<b>${esc(x.curso)}</b>`}</td><td class="hide-m">${x.data ? fmtD(x.data) : '—'}</td><td>${x.venc ? fmtD(x.venc) : '—'}</td><td><span class="tag ${s[0]}">${s[1]}</span></td></tr>`; }).join('')}</tbody></table></div>` : `<div class="empty">${v.length ? 'Nada neste filtro.' : 'Nenhum treinamento no controle desta empresa. As turmas entram sozinhas quando as presenças são confirmadas, e o treinamento da CIPA, quando é concluído no processo; os treinamentos antigos entram pelo botão "+ Treinamento já realizado".'}</div>`}
   ${fora.length ? `<details class="sec" style="margin-top:20px"><summary>Fora do acompanhamento · ${fora.length}</summary><div style="padding:0 20px 16px">${fora.map((x, i) => `<div class="tob">${esc([x.pessoa, x.curso].filter(Boolean).join(' · '))}${x.g && baseTr(E).saiuL(x.g) ? ' <span class="tag s-na">Desligado</span>' : x.g && baseTr(E).foraCip(x.g, x.cursoId) ? ' <span class="tag s-na">Não é cipista</span>' : ed ? ` <button class="lnk" data-vv="${i}">Voltar a acompanhar</button>` : ''}</div>`).join('')}</div></details>` : ''}`;
  const salvaCfg = async m => { const r = trRegs('cfg', E)[0]; await salvarRegistro('treinamento', r ? r.id : 'trcfg-' + E, hoje(), Object.assign({ fora: [] }, cfg, { k: 'cfg' }, m), E); trValEmp(); };
  $$('input[name=vM]').forEach(x => x.onchange = () => salvaCfg({ modo: x.value })); $('#vB').oninput = e => { TRV.q = e.target.value; const p = e.target.selectionStart; trValEmp(); $('#vB').focus(); $('#vB').setSelectionRange(p, p); }; $('#vF').onchange = e => { TRV.f = e.target.value; trValEmp(); };
  if ($('#vH')) $('#vH').onclick = () => histForm(E); if ($('#vP')) $('#vP').onclick = () => pdfValid(E, l);
  $$('[data-vv]').forEach(b => b.onclick = () => { const x = fora[+b.dataset.vv]; salvaCfg({ fora: (cfg.fora || []).filter(k => k !== x.key && !(x.g ? x.g.pks : []).some(z => k === 'f:' + z || k === 'p:' + z + '|' + x.cursoId)) }); });
  $$('tr[data-x]').forEach(t => t.onclick = () => { const x = v[+t.dataset.x], h = eventosTr(E).filter(r => r.dados.cursoId === x.cursoId && (!x.pk || (r.dados.participantes || []).some(p => (r.dados.k === 'hist' || p.ok) && (chNome(p.nome) === chNome(x.pessoa) || soDig(p.cpf) === x.pk)))).slice().sort((a, b) => fimTr(b.dados).localeCompare(fimTr(a.dados)));
    dialogo(`<h3 style="margin-top:0">${esc(x.pessoa || x.curso)}</h3>${x.pessoa ? `<p>${esc(x.curso)}${x.funcao ? ` · ${esc(x.funcao)}` : ''}</p>` : ''}<p class="hint">Histórico</p>${h.map(r => `<div class="tob"><button class="lnk" data-hh="${esc(r.id)}">${fmtD(fimTr(r.dados))}</button> ${r.dados.k === 'turma' && r.dados.certEm && x.pk && edTr() ? `<button class="sm" data-hr="${esc(r.id)}">Reimprimir certificado</button>` : ''}${blocoAnx(r.dados.anexos)}<span>${vencTr(r.dados) ? 'vence em ' + fmtD(vencTr(r.dados)) : 'sem vencimento'} · ${r.cipa ? 'processo da CIPA' : /^cipistas-/.test(r.id) ? 'lista de cipistas atuais' : r.dados.k === 'hist' ? 'lançado como já realizado' : 'turma do portal'}</span></div>`).join('') || (x.falta ? 'Obrigatório, ainda não feito.' : `Feito em ${fmtD(x.data)}, lançado na matriz.`)}
     ${ed ? `<p class="hint" style="margin-top:14px">Saiu da empresa ou não precisa mais?</p><div class="cbtns">${x.pk ? '<button class="sm" data-pa="f">Parar de acompanhar o funcionário</button>' : ''}<button class="sm" data-pa="k">Parar de acompanhar ${x.pk ? 'só este curso' : 'este curso'}</button></div>` : ''}<div class="dlgbar"><button id="hX">Fechar</button></div>`, fim => { $('#hX').onclick = () => fim(); $$('[data-pa]').forEach(b => b.onclick = () => { fim(); salvaCfg({ fora: (cfg.fora || []).concat(b.dataset.pa === 'f' ? 'f:' + x.pk : x.key) }); toast('Fora do acompanhamento'); }); $$('[data-hr]').forEach(b => b.onclick = () => { const t = S.registros.find(y => y.id === b.dataset.hr), p = t.dados.participantes.find(p => p.ok && (soDig(p.cpf) === x.pk || chNome(p.nome) === chNome(x.pessoa))); fim(); reimprime(t, [p]); }); $$('#dlgB [data-xb]').forEach(b => b.onclick = () => { fim(); verArquivo(b.dataset.xb, b.dataset.nm); }); $$('[data-hh]').forEach(b => b.onclick = () => { const r = S.registros.find(y => y.id === b.dataset.hh); fim(); if (r.modulo === 'cipa') return escolher(E, true).then(() => r.dados.tipo === 'cipistas' ? cipaLista() : cipaProc(r.id, 5)); r.dados.k === 'hist' ? histForm(E, r) : trVer(r.id); }); }); });
}
function histForm(E, r) {
  const d = r ? r.dados : { cursoId: '', data: '', meses: '', participantes: [] }, func = cfgTr(E).modo !== 'curso', ed = edTrE();
  dialogo(`<h3 style="margin-top:0">Treinamento já realizado</h3><p class="hint">${esc(nomeEmp(empresa(E)))}</p><div class="in2"><div class="f"><label>Treinamento *</label><select id="hC">${opCurso(d.cursoId)}</select></div><div class="duo"><div class="f"><label>Data de conclusão *</label><input type="date" id="hD" max="${hoje()}" value="${esc(d.data)}"></div><div class="f"><label>Validade em meses</label><input id="hM" inputmode="numeric" value="${esc(d.meses)}" placeholder="Em branco: a do curso. 0: não vence"></div></div>
    <div class="f"><label>Participantes${func ? ' *' : ' (opcional)'}</label><textarea id="hP" rows="6" placeholder="Nome, CPF, RG e função. Uma pessoa por linha; pode colar do Excel.">${esc((d.participantes || []).map(p => [p.nome, p.cpf, p.rg, p.funcao].join('\t').replace(/\t+$/, '')).join('\n'))}</textarea><span class="hint" id="hN"></span></div></div>
   <div class="dlgbar">${r && (isAdm() || (ed && S.versaoServ >= 39)) ? '<button class="dan" id="hE">Excluir</button><div style="flex:1"></div>' : ''}<button id="hX">Fechar</button>${ed ? '<button class="pri" id="hS">Salvar</button>' : ''}</div>`, fim => {
    const ps = () => { const l = []; juntaPessoas(l, lePessoas($('#hP').value)); return l; }, conta = () => { const n = ps().length; $('#hN').textContent = n ? `${n} pessoa(s)` : ''; }; $('#hP').oninput = conta; conta();
    $('#hC').onchange = () => { const c = curso($('#hC').value); if (c) $('#hM').value = c.dados.meses ?? ''; }; $('#hX').onclick = () => fim(); if ($('#hE')) $('#hE').onclick = async () => { fim(); if (await confirma('Excluir este lançamento?', 'Excluir')) { await excluirRegistro(r); trTela(); } };
    if ($('#hS')) $('#hS').onclick = async () => { const c = $('#hC').value, dt = $('#hD').value, m = $('#hM').value.trim(), l = ps(); if (!c) return toast('Escolha o treinamento.'); if (!dt || dt > hoje()) return toast('Informe a data de conclusão.'); if (m && !/^\d{1,3}$/.test(m)) return toast('Informe a validade em meses.'); if (func && !l.length) return toast('Informe os participantes.');
      await salvarRegistro('treinamento', r && r.id, dt, Object.assign({}, d, dadosCurso(c), { k: 'hist', data: dt, meses: m === '' ? '' : +m, participantes: l }), E); fim(); toast('Lançado no controle de validade'); trTela(); };
  });
}

/* ---------- cadastros ---------- */
/* ---------- relatório dos treinamentos realizados (administrador e secretária) ----------
   Entram as turmas com presença confirmada e o treinamento da CIPA concluído no processo. Os lançados no controle de validades sem turma
   (feitos antes do portal) só entram se a pessoa marcar. Conta como treinado só quem esteve presente. */
let TRL = null;
const ORG_REL = [['', 'Data'], ['mes', 'Mês'], ['curso', 'Treinamento'], ['instr', 'Instrutor'], ['emp', 'Empresa']];
const mesExtRel = d => { const [a, m] = String(d).split('-'); return MESES_EXT[m - 1].replace(/^./, c => c.toUpperCase()) + ' de ' + a; };
function linhasRel() {
  return S.empresas.flatMap(e => eventosTr(e.id).map(r => { const d = r.dados, ps = d.participantes || [], c = curso(d.cursoId), turma = d.k === 'turma';
    const ins = turma ? nomeInstr(d) : r.cipa ? String(((S.registros.find(x => x.id === r.id) || { dados: {} }).dados.treino || {}).instrutor || '').trim() || '—' : '—';
    return { ini: d.data || '', fim: d.dataFim && d.dataFim !== d.data ? d.dataFim : '', curso: c ? c.dados.nome : d.curso, instr: ins, emp: nomeEmp(e), empId: e.id, carga: Number(String(d.carga || '').replace(',', '.')) || 0, n: turma ? ps.filter(p => p.ok).length : ps.length, antigo: !turma && !r.cipa }; })).filter(x => x.ini);
}
function filtraRel(todas) {
  const f = TRL, ig = (a, b) => !b || chNome(a) === chNome(b);
  return todas.filter(x => (f.antigos || !x.antigo) && (!f.de || (x.fim || x.ini) >= f.de) && (!f.ate || x.ini <= f.ate) && ig(x.curso, f.curso) && ig(x.instr, f.instr) && (!f.emp || x.empId === f.emp)).sort((a, b) => a.ini.localeCompare(b.ini) || a.emp.localeCompare(b.emp, 'pt-BR'));
}
const somaRel = l => ({ t: l.length, n: l.reduce((a, x) => a + x.n, 0), h: Math.round(l.reduce((a, x) => a + x.carga, 0) * 10) / 10, e: new Set(l.map(x => x.empId)).size });
const numRel = v => Number(v).toLocaleString('pt-BR');
function gruposRel(l) {
  const o = TRL.org; if (!o) return [['', l]];
  const g = {}; l.forEach(x => { const k = o === 'mes' ? x.ini.slice(0, 7) : o === 'emp' ? x.emp + '|' + x.empId : chNome(x[o]); (g[k] = g[k] || { t: o === 'mes' ? mesExtRel(x.ini) : o === 'emp' ? x.emp : x[o], l: [] }).l.push(x); });
  return Object.keys(g).sort((a, b) => a.localeCompare(b, 'pt-BR')).map(k => [g[k].t === '—' ? 'Instrutor não informado' : g[k].t, g[k].l]);
}
const perRel = x => fmtD(x.ini) + (x.fim ? ' a ' + fmtD(x.fim) : ''), cargaRel = x => x.carga ? numRel(x.carga) + ' h' : '—', plRel = (n, u, v) => `${numRel(n)} ${n === 1 ? u : v}`;
const subRel = l => { const s = somaRel(l); return `${plRel(s.t, 'treinamento', 'treinamentos')} · ${plRel(s.n, 'pessoa treinada', 'pessoas treinadas')} · ${numRel(s.h)} h`; };
function trRelat() {
  if (!edTr()) return trTurmas();
  TRL = TRL || { de: hoje().slice(0, 4) + '-01-01', ate: hoje(), curso: '', instr: '', emp: '', org: '', antigos: false };
  const todas = linhasRel(), f = TRL, un = l => { const v = {}; l.forEach(x => { if (x && x !== '—' && !v[chNome(x)]) v[chNome(x)] = x; }); return Object.values(v).sort((a, b) => a.localeCompare(b, 'pt-BR')); };
  const op = (l, s, t) => `<option value="">${t}</option>` + l.map(([v, n]) => `<option value="${esc(v)}" ${v === s ? 'selected' : ''}>${esc(n)}</option>`).join(''), emps = {}; todas.forEach(x => emps[x.empId] = x.emp);
  const cs = un(todas.map(x => x.curso).concat(cursos().map(c => c.dados.nome))), is = un(todas.map(x => x.instr).concat(instrutores().map(i => i.dados.nome)));
  $('#trC').innerHTML = `<div class="sec"><h2>Treinamentos realizados</h2><div class="in">
    <div class="f c6"><label for="lDe">Período: de</label><input type="date" id="lDe" data-l="de" value="${esc(f.de)}"></div><div class="f c6"><label for="lAt">até</label><input type="date" id="lAt" data-l="ate" value="${esc(f.ate)}"></div>
    <div class="f c6"><label for="lCu">Treinamento</label><select id="lCu" data-l="curso">${op(cs.map(x => [x, x]), f.curso, 'Todos os treinamentos')}</select></div><div class="f c6"><label for="lIn">Instrutor</label><select id="lIn" data-l="instr">${op(is.map(x => [x, x]), f.instr, 'Todos os instrutores')}</select></div>
    <div class="f c6"><label for="lEm">Empresa</label><select id="lEm" data-l="emp">${op(Object.keys(emps).map(k => [k, emps[k]]).sort((a, b) => a[1].localeCompare(b[1], 'pt-BR')), f.emp, 'Todas as empresas')}</select></div><div class="f c6"><label for="lOr">Organizar por</label><select id="lOr" data-l="org">${ORG_REL.map(([v, n]) => `<option value="${v}" ${v === f.org ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div class="f c12"><div class="opts"><label><input type="checkbox" id="lAn" ${f.antigos ? 'checked' : ''}>Incluir treinamentos lançados sem turma, feitos antes do portal</label></div></div></div></div><div id="lR"></div>`;
  const mostra = () => {
    const erro = f.de && f.ate && f.ate < f.de, l = erro ? [] : filtraRel(todas), s = somaRel(l);
    $('#lR').innerHTML = `<div class="cards">${[[s.t, 'Treinamentos'], [s.n, 'Pessoas treinadas'], [s.h, 'Horas de treinamento'], [s.e, 'Empresas']].map(([n, t]) => `<div class="card"><b>${numRel(n)}</b><span>${t}</span></div>`).join('')}</div>
     <div class="toolbar"><div style="flex:1" class="hint">Uma pessoa que fez mais de um treinamento conta uma vez em cada um.</div><button class="pri" id="lP" ${l.length ? '' : 'disabled'}><em class="i i-doc"></em> Gerar relatório em PDF</button></div>
     ${l.length ? gruposRel(l).map(([t, g]) => `${t ? `<div class="grp" style="margin-bottom:4px">${esc(t)}</div><p class="hint" style="margin:0 0 10px">${subRel(g)}</p>` : ''}<div style="overflow:auto"><table class="list"><thead><tr><th>Data</th><th>Treinamento</th><th>Empresa</th><th class="hide-m">Instrutor</th><th class="hide-m">Carga</th><th>Treinados</th></tr></thead><tbody>${g.map(x => `<tr><td style="white-space:nowrap">${fmtD(x.ini)}${x.fim ? '<br><span class="hint">até ' + fmtD(x.fim) + '</span>' : ''}</td><td><b>${esc(x.curso)}</b></td><td>${esc(x.emp)}</td><td class="hide-m">${esc(x.instr)}</td><td class="hide-m">${cargaRel(x)}</td><td>${numRel(x.n)}</td></tr>`).join('')}</tbody></table></div>`).join('')
      : `<div class="empty">${erro ? 'A data final não pode ser antes da inicial.' : 'Nenhum treinamento realizado com estes filtros. Só entram as turmas com presença confirmada.'}</div>`}`;
    $('#lP').onclick = () => pdfRelTr(l);
  };
  $$('#trC [data-l]').forEach(x => x.onchange = () => { f[x.dataset.l] = x.value; mostra(); }); $('#lAn').onchange = e => { f.antigos = e.target.checked; mostra(); }; mostra();
}
function pdfRelTr(l) {
  const f = TRL, s = somaRel(l), li = (a, b) => `<div><small>${a}</small><b>${b}</b></div>`;
  const per = f.de && f.ate ? `${fmtD(f.de)} a ${fmtD(f.ate)}` : f.de ? 'A partir de ' + fmtD(f.de) : f.ate ? 'Até ' + fmtD(f.ate) : 'Todo o período';
  return pdfHtml(`<div class="insp">${CSS_INSP}<style>.insp .ivt{page-break-inside:auto}.insp .ivt .d{text-align:right}</style><div class="ih"><img src="img/logo-doc.png"><div style="flex:1"><div class="ik">Romseg · Segurança e Saúde do Trabalho</div><h1>Relatório de treinamentos realizados</h1></div></div>
   <div class="igrid">${li('Período', per)}${li('Treinamento', esc(f.curso || 'Todos'))}${li('Instrutor', esc(f.instr || 'Todos'))}${li('Empresa', esc(f.emp ? nomeEmp(empresa(f.emp)) : 'Todas'))}</div>
   <div class="igrid">${li('Treinamentos', numRel(s.t))}${li('Pessoas treinadas', numRel(s.n))}${li('Horas de treinamento', numRel(s.h))}${li('Empresas atendidas', numRel(s.e))}</div>
   ${gruposRel(l).map(([t, g]) => `${t ? `<div style="page-break-inside:avoid" class="pq"><h2 style="margin:14px 0 0">${esc(t)}</h2><div style="font-size:8.5pt;color:#5d6b66">${subRel(g)}</div></div>` : ''}<table class="ivt"><tr><th style="width:${g.some(x => x.fim) ? 17 : 9}%">Data</th><th style="width:27%">Treinamento</th><th>Empresa</th><th style="width:18%">Instrutor</th><th class="d" style="width:7%">Carga</th><th class="d" style="width:8%">Treinados</th></tr>${g.map(x => `<tr><td style="white-space:nowrap">${perRel(x)}</td><td><b>${esc(x.curso)}</b></td><td>${esc(x.emp)}</td><td>${esc(x.instr)}</td><td class="d">${cargaRel(x)}</td><td class="d">${numRel(x.n)}</td></tr>`).join('')}</table>`).join('')}
   <p style="font-size:8pt;color:#5d6b66;margin:10px 0 0">Conta como treinado só quem teve a presença confirmada. Uma pessoa que fez mais de um treinamento conta uma vez em cada um.</p><div class="irod">Emitido em ${fmtD(hoje())} por ${esc(S.user.nome)} · Portal ROMSEG</div></div>`,
   'Relatorio_de_treinamentos_' + [f.de, f.ate].filter(Boolean).join('_a_') + '.pdf', true);
}
function trCursos() {
  $('#trC').innerHTML = `<div class="toolbar"><input id="cQ" placeholder="Buscar por curso ou observação…" aria-label="Buscar curso" value="${esc(TRV.cq || '')}"><button class="pri" id="cN">+ Curso</button></div><div id="cB"></div>`;
  const lin = () => { const q = norm(TRV.cq || '').trim(), l = cursos().filter(c => !q || norm(c.dados.nome + ' ' + (c.dados.obs || '')).includes(q));
    $('#cB').innerHTML = l.length ? `<div class="sec">${tabCol(['Curso', 'Carga horária', 'Observação', 'Validade'], l.map(c => `<tr class="cl" data-c="${esc(c.id)}"><td><b>${esc(c.dados.nome)}</b></td><td data-l="Carga horária">${c.dados.carga ? esc(c.dados.carga) + ' h' : '—'}</td><td data-l="Observação"><span style="white-space:pre-wrap;overflow-wrap:anywhere">${c.dados.obs ? esc(c.dados.obs) : '—'}</span></td><td data-l="Validade">${+c.dados.meses ? c.dados.meses + ' meses' : c.dados.meses === 0 ? 'Não vence' : '<span class="tag s-ab" style="white-space:nowrap">A definir</span>'}</td></tr>`))}</div>` : '<div class="empty">Nenhum curso encontrado.</div>';
    $$('tr[data-c]').forEach(t => t.onclick = () => cursoForm(t.dataset.c)); };
  $('#cQ').oninput = e => { TRV.cq = e.target.value; lin(); }; $('#cN').onclick = () => cursoForm(); lin();
}
function cursoForm(id) {
  const c = id ? curso(id) : null, d = c ? c.dados : { nome: '', nomeCert: '', texto: 'concluiu o treinamento de', carga: '', meses: '', blocos: [] }, b = [0, 1, 2, 3].map(i => d.blocos[i] || { t: '', c: '', i: '' }), qRT = qualsDe((regRT() || { dados: {} }).dados); VIEW = null; SUJO = false;
  $('#view').innerHTML = topo(c ? d.nome : 'Novo curso') + `<div id="cuF"><div class="sec"><h2>Dados do curso</h2><div class="in"><div class="f c12"><label for="uN">Nome do curso *</label><input id="uN" value="${esc(d.nome)}" list="uL"><datalist id="uL">${INT_TIPOS.treino.sug.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div><div class="f c6"><label for="uH">Carga horária (horas)</label><input id="uH" inputmode="decimal" value="${esc(d.carga)}"></div><div class="f c6"><label for="uM">Validade em meses</label><input id="uM" inputmode="numeric" value="${esc(d.meses ?? '')}" placeholder="0 = não vence"></div>
    <div class="f c12"><label for="uO">Observação</label><textarea id="uO" rows="2" maxlength="300" placeholder="Ex.: turma de até 20 pessoas; exige parte prática">${esc(d.obs)}</textarea><span class="hint">Só para a equipe. Aparece na lista de cursos. Não sai no certificado nem na lista de presença.</span></div><div class="f c12"><label for="uT">Texto do certificado (vem depois da empresa e do CNPJ)</label><textarea id="uT" rows="2">${esc(d.texto)}</textarea></div><div class="f c12"><label for="uR">Qualificação do responsável técnico neste curso</label>${qRT.length ? `<select id="uR">${opQual(qRT, d.rtQ)}</select>` : '<span class="hint">Cadastre as qualificações em Instrutores, no nome do responsável técnico.</span>'}</div><div class="f c12"><label>Mostrar no certificado, dos treinandos</label>${ckDocs({ rg: d.tRg !== false, cpf: d.tCpf !== false }, 'u')}</div><div class="f c12"><label for="uI">RG e CPF do instrutor no certificado</label><select id="uI">${IDOC.map(([k, t]) => `<option value="${k}" ${k === (d.iDoc || '') ? 'selected' : ''}>${t}</option>`).join('')}</select><span class="hint">Na turma dá para trocar.</span></div></div></div>
   <div class="grp">Conteúdo programático</div><p class="hint">Sai no verso do certificado e na lista de presença. Use de 1 a 4 blocos, com um item por linha.</p>
   ${b.map((x, i) => `<div class="sec"><div class="in"><div class="f c8"><label for="b${i}t">Bloco ${i + 1}: título</label><input id="b${i}t" value="${esc(x.t)}"></div><div class="f c4"><label for="b${i}c">Carga horária</label><input id="b${i}c" value="${esc(x.c)}" placeholder="Ex.: 2h"></div><div class="f c12"><label for="b${i}i">Itens</label><textarea id="b${i}i" rows="5">${esc(x.i)}</textarea></div></div></div>`).join('')}
   <div class="formbar">${c && !CURSOS_BASE.includes(c) && (isAdm() || (edTr() && S.versaoServ >= 41)) ? '<button class="dan" id="uD">Excluir</button>' : ''}<div style="flex:1"></div><button id="uV">Voltar</button><button class="pri" id="uS">Salvar</button></div></div>`;
  const volta = () => trTela('', 'curso'); ligaVolta(volta); $('#uV').onclick = () => sairTela(volta); $$('#cuF input,#cuF textarea,#cuF select').forEach(x => x.oninput = () => { SUJO = true; });
  if ($('#uD')) $('#uD').onclick = async () => { const ab = trRegs('turma').filter(r => r.dados.cursoId === c.id && r.dados.status === 'Em andamento').length, mt = trRegs('matriz').filter(r => (r.dados.cursos || []).includes(c.id)).length;
    if (!(await confirma(`Excluir o curso “${d.nome}” do cadastro? Vale para todas as empresas. As turmas já feitas continuam no controle.${ab ? ` Atenção: há ${ab} turma(s) em andamento com ele.` : ''}${mt ? ` Ele também sai da matriz de ${mt} empresa(s).` : ''}`, 'Excluir'))) return; await excluirRegistro(c); SUJO = false; volta(); };
  $('#uS').onclick = async () => { const n = { k: 'curso', nome: $('#uN').value.trim(), carga: $('#uH').value.trim().replace(',', '.'), meses: $('#uM').value.trim(), texto: $('#uT').value.trim(), obs: $('#uO').value.trim(), nomeCert: d.nomeCert || '', blocos: b.map((_, i) => ({ t: $(`#b${i}t`).value.trim(), c: $(`#b${i}c`).value.trim(), i: $(`#b${i}i`).value.split('\n').map(x => x.trim()).filter(Boolean).join('\n') })).filter(x => x.t || x.i) };
    n.tRg = $('#utRg').checked; n.tCpf = $('#utCpf').checked; n.iDoc = $('#uI').value; if ($('#uR')) n.rtQ = $('#uR').value; else if (d.rtQ) n.rtQ = d.rtQ;
    if (!n.nome) return toast('Informe o nome do curso.'); if (n.carga && !(+n.carga > 0)) return toast('Confira a carga horária.'); if (n.meses && !/^\d{1,3}$/.test(n.meses)) return toast('Informe a validade em meses.'); if (cursos().some(x => x.id !== id && chNome(x.dados.nome) === chNome(n.nome))) return toast('Já existe um curso com este nome.'); n.meses = n.meses === '' ? '' : +n.meses;
    await salvarRegistro('treinamento', id || null, hoje(), n, '*'); SUJO = false; toast('Curso salvo'); volta(); };
  window.scrollTo(0, 0);
}
function trInstr() {
  const rt = regRT(), l = instrutores().filter(x => x !== rt), txQ = d => qualsDe(d).map(x => esc(nomeQual(x))).join('<br>'), qr = rt ? txQ(rt.dados) : '';
  $('#trC').innerHTML = `<button class="tile solto" id="iT"><div class="ic"><em class="i i-escudo"></em></div><div style="flex:1"><b>${esc(RESP_TEC)}</b><span>Responsável técnico${qr ? '<br>' + qr : ' · falta cadastrar as qualificações'}</span></div>${SETA}</button><div class="toolbar"><div class="sp"></div><button class="pri" id="iN">+ Instrutor</button></div>${l.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Instrutor</th><th>Qualificações e registros</th></tr></thead><tbody>${l.map(c => `<tr class="cl" data-i="${esc(c.id)}"><td><b>${esc(c.dados.nome)}</b></td><td>${txQ(c.dados) || '<span class="hint">Não informados</span>'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Cadastre os instrutores com os dados que saem no certificado e na lista de presença.</div>'}`;
  $('#iT').onclick = () => instrForm(rt, RESP_TEC); $('#iN').onclick = () => instrForm(); $$('tr[data-i]').forEach(t => t.onclick = () => instrForm(instrutores().find(x => x.id === t.dataset.i)));
}
function instrForm(r, nome) {
  const d = r ? r.dados : { nome: nome || '', papel: nome ? '' : 'Coordenador do Curso', qualif: '', reg: '', rg: '', cpf: '', usuario: '' }, trava = !isAdm() && !!d.usuario; let nova = null;
  const qs = JSON.parse(JSON.stringify(qualsDe(d))); if (!qs.length) qs.push({ id: uid(), q: '', reg: '' }); let cq = d.cipaQ || qs[0].id;
  dialogo(`<h3 style="margin-top:0">${mesmoNome(d.nome, RESP_TEC) ? 'Responsável técnico' : 'Instrutor'}</h3><div class="in2"><div class="f"><label for="iA">Nome completo *</label><input id="iA" value="${esc(d.nome)}" ${mesmoNome(d.nome, RESP_TEC) ? 'readonly' : ''}></div><div class="f"><label>Linhas abaixo da assinatura, no certificado</label><textarea id="iB" rows="3" placeholder="Ex.: Coordenador do Curso&#10;Instrutor APH e PCI">${esc(d.papel)}</textarea></div><div class="duo"><div class="f"><label>RG</label><input id="iR" value="${esc(d.rg)}"><label class="hint" style="display:flex;gap:7px;align-items:center;margin-top:6px"><input type="checkbox" id="iVR" style="width:auto" ${verDoc(d, 'verRg') ? 'checked' : ''}> Mostrar no certificado</label></div><div class="f"><label>CPF</label><input id="iC" value="${esc(d.cpf)}"><label class="hint" style="display:flex;gap:7px;align-items:center;margin-top:6px"><input type="checkbox" id="iVC" style="width:auto" ${verDoc(d, 'verCpf') ? 'checked' : ''}> Mostrar no certificado</label></div></div>
    <div class="f" id="iQs"><label>Qualificações</label><div id="iL"></div><button type="button" class="sm" id="iMais" style="margin-top:12px">+ Qualificação</button><span class="hint" style="display:block;margin-top:8px">${mesmoNome(d.nome, RESP_TEC) ? 'Em cada curso você escolhe qual delas sai na lista de presença e no certificado. Curso sem escolha usa a primeira. A assinatura que sai nos certificados é a que você cadastrou em Minha assinatura.' : 'Saem na lista de presença e no certificado. A primeira é a principal; na turma dá para trocar.'}</span></div>${isAdm() ? '' : '<div hidden>'}<div class="f"><label>Usuário do portal</label><select id="iU"><option value="">Não usa o portal</option>${S.usuarios.filter(u => u.ativo === 'Sim' && u.perfil !== 'Cliente').map(u => `<option value="${esc(u.id)}" ${u.id === d.usuario ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select></div>${isAdm() ? '' : '</div>'}<div class="f" id="iZ"><label>Assinatura para os certificados</label><div class="sigprev" id="iP"><span class="hint">${d.ass ? 'Assinatura cadastrada' : 'Nenhuma assinatura cadastrada'}</span></div><div class="cbtns" style="margin-top:8px"><label class="btn sm"><em class="i i-imagem"></em> Escolher imagem<input type="file" id="iF" accept="image/*" hidden></label>${d.ass ? '<button type="button" class="sm dan" id="iK">Remover</button>' : ''}</div><span class="hint">Foto ou imagem em fundo branco. Cadastre só com a autorização do instrutor.</span></div><p class="hint" id="iY">Sai nos certificados a assinatura que a própria pessoa cadastrou em Minha assinatura.</p></div>
   <div class="dlgbar">${r && isAdm() ? '<button class="dan" id="iE">Excluir</button><div style="flex:1"></div>' : ''}<button id="iX">${trava ? 'Fechar' : 'Cancelar'}</button>${trava ? '' : '<button class="pri" id="iS">Salvar</button>'}</div>`, fim => {
    const des = () => { if (!qs.some(x => x.id === cq)) cq = qs[0].id;
      $('#iL').innerHTML = qs.map((x, i) => `<div class="cipl"><div class="f"><label for="iq${i}">${i ? `Qualificação ${i + 1}` : 'Qualificação principal'}</label><input id="iq${i}" data-q="${i}.q" maxlength="120" value="${esc(x.q)}" placeholder="Ex.: Técnico de Segurança do Trabalho"></div><div class="f"><label for="ir${i}">Número de registro</label><input id="ir${i}" data-q="${i}.reg" maxlength="60" value="${esc(x.reg)}" placeholder="Ex.: MTE/BA 000000"></div>${qs.length > 1 ? `<div class="cipr"><label class="hint"><input type="radio" name="iCq" value="${esc(x.id)}" ${x.id === cq ? 'checked' : ''}> Usar no treinamento da CIPA</label><button type="button" class="lnk dan" data-qx="${i}">Remover</button></div>` : ''}</div>`).join('');
      $$('#iL [data-q]').forEach(el => el.oninput = () => { const [i, k] = el.dataset.q.split('.'); qs[+i][k] = el.value; }); $$('#iL [name=iCq]').forEach(el => el.onchange = () => { cq = el.value; });
      $$('#iL [data-qx]').forEach(el => el.onclick = () => { qs.splice(+el.dataset.qx, 1); des(); }); };
    des(); $('#iMais').hidden = trava; $('#iMais').onclick = () => { qs.push({ id: uid(), q: '', reg: '' }); des(); $('#iq' + (qs.length - 1)).focus(); };
    const modo = () => { const u = !!$('#iU').value; $('#iZ').hidden = u; $('#iY').hidden = !u; }; $('#iU').onchange = modo; modo(); if (trava) { $$('#dlgB input,#dlgB textarea,#iL button').forEach(x => x.disabled = true); $('#iX').onclick = () => fim(); return; }
    if (d.ass && !d.usuario && navigator.onLine) api('assinaturaInstrutor', S.token, { instrutor: r.id }).then(b => { if (b && nova === null && $('#iP')) $('#iP').innerHTML = `<img src="data:image/png;base64,${b}" alt="Assinatura atual">`; }).catch(() => { });
    $('#iF').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (!navigator.onLine) return toast('Para cadastrar a assinatura é preciso estar conectado.'); try { nova = await preparaAssinatura(f); $('#iP').innerHTML = `<img src="${nova}" alt="Nova assinatura">`; } catch (x) { toast(x.message, 5000); } };
    if ($('#iK')) $('#iK').onclick = () => { nova = ''; $('#iP').innerHTML = '<span class="hint">Será removida ao salvar</span>'; };
    $('#iX').onclick = () => fim(); if ($('#iE')) $('#iE').onclick = async () => { fim(); if (await confirma('Excluir este instrutor?', 'Excluir')) { await excluirRegistro(r); trTela(); } };
    $('#iS').onclick = async () => { const n = { k: 'instrutor', nome: $('#iA').value.trim(), papel: $('#iB').value.trim(), rg: $('#iR').value.trim(), cpf: fmtCpf($('#iC').value), verRg: $('#iVR').checked, verCpf: $('#iVC').checked, usuario: $('#iU').value }; if (!n.nome) return toast('Informe o nome.');
      const l = qs.map(x => ({ id: x.id, q: x.q.replace(/\s+/g, ' ').trim(), reg: x.reg.trim() })).filter(x => x.q || x.reg); if (l.some(x => !x.q)) return toast('Informe a qualificação de cada número de registro.', 4000);
      n.quals = l; n.qualif = (l[0] || {}).q || ''; n.reg = (l[0] || {}).reg || ''; n.cipaQ = l.some(x => x.id === cq) ? cq : ''; n.ass = d.ass || ''; const rec = await salvarRegistro('treinamento', r ? r.id : null, hoje(), n, '*'); fim(); if (nova !== null && !n.usuario) { await esperarSync(); await sincronizar(); await esperarSync(); try { await call('Salvando assinatura…', 'salvarAssinaturaInstrutor', S.token, rec.id, nova.split(',')[1] || ''); await sincronizar(); await esperarSync(); } catch (e) { return trTela(); } } toast('Instrutor salvo'); trTela(); };
  });
}

/* ---------- documentos ---------- */
const arqTr = (t, r) => [t, r.dados.curso, nomeEmp(empresa(r.empresa)), r.dados.data].join('_').replace(/[^\wÀ-ú-]+/g, '_').slice(0, 110) + '.pdf';
/* dias do treinamento, para uma folha de presença por dia: do início ao término, só dias úteis;
   se o início ou o término cair em fim de semana ou feriado, conta todos os dias */
function diasTreino(ini, fim, uf) {
  if (!dataOk(ini) || !dataOk(fim) || fim <= ini) return [ini || ''];
  const util = x => diaUtil(x, uf) === x, todos = !util(ini) || !util(fim), l = [];
  for (let x = ini; x <= fim && l.length < 60; x = addDias(x, 1)) if (todos || util(x)) l.push(x);
  return l;
}
/* lista de presença no modelo da Romseg: serve para os treinamentos e para o treinamento da CIPA.
   x: tema, emp (id), local, instrutor (nome e qualificação), data, dataFim, carga, ps [{ nome }], conteudo (HTML) */
function htmlLista(x) {
  const dias = diasTreino(x.data, x.dataFim, (empresa(x.emp) || {}).uf);
  const e = empresa(x.emp) || {}, ps = x.ps, n = Math.max(25, ps.length + 3), td = 'border:1px solid #222;padding:4px 7px;vertical-align:middle', vd = 'background:#00a651;color:#fff;font-weight:bold;text-align:center;' + td;
  const cab = `<table style="width:100%;border-collapse:collapse;margin-bottom:12px"><tr><td style="${td};width:22%"><img src="img/logo-doc.png" style="height:28px;display:block;margin:auto"></td><td style="${td};text-align:center;font-weight:bold;font-size:12pt">LISTA DE PRESENÇA</td></tr></table>`;
  const fant = e.fantasia && e.fantasia !== e.razao ? ` (${e.fantasia})` : '';
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:9.5pt;color:#111;background:#fff">${dias.map((dia, k) => `${k ? '<div class="quebra"></div><div style="height:4px"></div>' : ''}${cab}<table style="width:100%;border-collapse:collapse">
    <tr><td colspan="3" style="${td}"><b>Evento / Tema:</b> ${esc(x.tema)}</td></tr><tr><td colspan="3" style="${td}"><b>Empresa:</b> <b>${esc((e.razao || nomeEmp(e)) + fant)}</b></td></tr><tr><td colspan="3" style="${td}"><b>Local:</b> ${esc(x.local)}</td></tr>
    <tr><td colspan="3" style="${td}"><b>Instrutor(a):</b> ${esc(x.instrutor)}</td></tr><tr><td colspan="3" style="${td}"><b>Responsável técnico:</b> ${esc(txtInstr(RESP_TEC, x.rt))}</td></tr>
    <tr><td colspan="3" style="${td};text-align:center"><b>Data:</b> ${fmtD(dia)}${dias.length > 1 ? ` (dia ${k + 1} de ${dias.length})` : ''} &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; <b>Carga Horária:</b> ${x.carga ? String(x.carga).padStart(2, '0') : '____'} horas${dias.length > 1 ? ' no total' : ''}</td></tr>
    <tr><td style="${vd};width:6%">Nº</td><td style="${vd};width:56%">Colaborador</td><td style="${vd}">Assinatura</td></tr>
    ${Array.from({ length: n }, (_, i) => `<tr><td style="${td};height:25px;text-align:center">${String(i + 1).padStart(2, '0')}</td><td style="${td}">${esc(((ps[i] || {}).nome || '').toUpperCase())}</td><td style="${td}"></td></tr>`).join('')}</table>`).join('')}
    <div class="quebra"></div><div style="height:4px"></div>${cab}<table style="width:100%;border-collapse:collapse"><tr><td colspan="3" style="${vd}">Conteúdo Programático</td></tr><tr><td colspan="3" style="${td};line-height:1.45;font-size:9pt">${x.conteudo || '&nbsp;'}</td></tr>
    <tr><td colspan="3" style="${td};height:50px">Assinatura Instrutor(a):</td></tr></table></div>`;
}
async function pdfLista(r) {
  const d = r.dados, c = (curso(d.cursoId) || { dados: { blocos: [] } }).dados, sn = fotoCert(r), ins = sn.ins;
  return await pdfHtml(htmlLista({ tema: 'Treinamento – ' + d.curso, emp: r.empresa, local: d.local, instrutor: txtInstr(ins.nome || d.instrutorNome, ins), rt: sn.rt, data: d.data, dataFim: d.dataFim, carga: d.carga, ps: d.participantes || [],
    conteudo: c.blocos.map(b => `<div style="text-align:center;font-weight:bold;margin-top:4px">${esc(b.t)}${b.c ? ` (${esc(b.c)})` : ''}</div><div style="text-align:justify">${esc(b.i.split('\n').join('; '))}.</div>`).join('') }), arqTr('Lista_de_presenca', r));
}
/* protocolo de entrega dos certificados, com o mini relatório do curso */
function pdfProt(r) {
  const d = r.dados, e = empresa(r.empresa) || {}, ps = d.participantes || [], pr = ps.filter(p => p.ok), li = (a, b) => `<tr><td style="width:36%"><b>${a}</b></td><td>${b}</td></tr>`;
  return pdfHtml(`<div class="cdoc">${CSS_DOC}${cabDoc()}<h1>PROTOCOLO DE ENTREGA DE CERTIFICADOS</h1>
    <p><b>1. Relatório do curso</b></p><table><tbody>${li('Treinamento', esc(d.curso))}${li('Data', fmtD(d.data) + (d.dataFim ? ' a ' + fmtD(d.dataFim) : ''))}${li('Carga horária', esc(String(d.carga).replace('.', ',')) + ' horas')}${d.local ? li('Local', esc(d.local)) : ''}${li('Instrutor', esc(nomeInstr(d)))}${li('Nº de inscritos', ps.length)}${li('Nº de treinados', pr.length)}${vencTr(d) ? li('Validade do treinamento', fmtD(vencTr(d))) : ''}</tbody></table>
    <p><b>2. Relação dos treinados</b></p>
    <table><thead><tr><th style="width:7%">Nº</th><th>Nome</th><th style="width:36%">Função</th></tr></thead><tbody>${pr.map((p, i) => `<tr><td>${String(i + 1).padStart(2, '0')}</td><td>${esc(p.nome)}</td><td>${esc(p.funcao)}</td></tr>`).join('')}</tbody></table>
    <div class="pq"><p><b>3. Ciência do recebimento pela empresa</b></p><p>A empresa <b>${esc(e.razao || nomeEmp(e))}</b>${e.cnpj ? `, CNPJ ${esc(e.cnpj)},` : ''} declara ter recebido da Romseg ${pr.length === 1 ? 'o certificado do participante relacionado' : `os ${pr.length} certificados dos participantes relacionados`} acima.</p><p>Recebido em ____/____/________</p><div class="ass" style="margin-top:44px;justify-content:center"><div style="flex:0 1 60%">Responsável pela empresa<br><b>${esc(e.razao || nomeEmp(e))}</b><br>Nome: ______________________________<br>Cargo: ______________________________</div></div></div></div>`, arqTr('Protocolo_de_entrega', r));
}
async function pdfValid(E, l) {
  const func = cfgTr(E).modo !== 'curso';
  await pdfHtml(`<div class="cdoc">${CSS_DOC}${cabDoc()}<h1>CONTROLE DE VALIDADE DE TREINAMENTOS</h1><p>Situação em ${fmtD(hoje())}. ${l.filter(x => stTr(x)[2] === 0).length} vencido(s) e ${l.filter(x => stTr(x)[2] === 1).length} a vencer em até ${DIAS_AVISO} dias.</p><table><thead><tr>${func ? '<th>Funcionário</th><th>Função</th>' : ''}<th>Treinamento</th><th>Realizado em</th><th>Vencimento</th><th>Situação</th></tr></thead><tbody>${l.map(x => `<tr>${func ? `<td>${esc(x.pessoa)}</td><td>${esc(x.funcao)}</td>` : ''}<td>${esc(x.curso)}</td><td>${x.data ? fmtD(x.data) : '—'}</td><td>${x.venc ? fmtD(x.venc) : '—'}</td><td>${stTr(x)[1]}</td></tr>`).join('')}</tbody></table></div>`, 'Validade_de_treinamentos_' + nomeEmp(empresa(E)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 40) + '.pdf', func);
}
/* Certificado desenhado direto no PDF (texto de verdade, aceita turmas grandes). Medidas em pontos do modelo de 780 x 540. */
const urlDados = u => fetch(u).then(r => { if (!r.ok) throw Error('Modelo do certificado indisponível. Conecte-se à internet e tente de novo.'); return r.blob(); }).then(b => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(b); }));
async function assCert(r) {
  const ri = instrutores().find(x => x.id === r.dados.instrutor), nome = nomeInstr(r.dados); let b = '';
  if (navigator.onLine) { if (S.registros.find(x => x.id === r.id)._pendente) { await sincronizar(); await esperarSync(); } try { b = await call('Buscando assinatura…', 'assinaturaInstrutor', S.token, { turma: r.id }); } catch (e) { return null; } if (b) return 'data:image/png;base64,' + b; }
  else if (ri && ri.dados.usuario === S.user.id && S.assSrc) return S.assSrc;
  return (await confirma(navigator.onLine ? `${nome} não tem assinatura cadastrada. Emitir com o espaço em branco para assinar?` : 'Sem internet não dá para buscar a assinatura. Emitir com o espaço em branco para assinar?', 'Emitir')) ? '' : null;
}
/* Modelo único de certificado da Romseg (treinamentos e CIPA), frente e verso por pessoa.
   x: arquivo, trechos (texto da frente, [texto, negrito]), titulo, periodo, carga, local, validade, blocos [{ t, c, i }], cidadeData,
      instrutor { nome, linhas }, assinatura (imagem ou ''), pessoas [{ nome, rg, cpf }] */
const CERT = { verde: [22, 74, 53], claro: [0, 127, 104], meio: [27, 92, 68], texto: [38, 50, 45], suave: [104, 120, 113], fio: [205, 216, 211] };
const ROMSEG = ['Romseg Consultoria em Segurança e Saúde do Trabalho', 'CNPJ 23.828.649/0001-09 · contato@romseg.com.br · +55 71 98160-0850 | 75 99980-1478'];
async function geraCert(x) {
  await libPdf(); const [kanit, normal, forte, logo] = await Promise.all(['fontes/kanit-500.ttf', 'fontes/public-400.ttf', 'fontes/public-600.ttf', 'img/logo-doc.png'].map(urlDados));
  const w = document.createElement('div'); w.textContent = '.'; const pdf = await html2pdf().set({ margin: 0, html2canvas: { scale: 1 }, jsPDF: { unit: 'pt', format: 'a4', orientation: 'landscape' } }).from(w).toPdf().get('pdf');
  [['Kanit', kanit], ['Sans', normal], ['SansB', forte]].forEach(([n, d]) => { pdf.addFileToVFS(n + '.ttf', d.split(',')[1]); pdf.addFont(n + '.ttf', n, 'normal'); });
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight(), M = 62, FX = 164, lp = t => String(t == null ? '' : t).replace(/[\u00a0\t]/g, ' ');
  const f = (n, s, c) => { pdf.setFont(n, 'normal'); pdf.setFontSize(s); if (c) pdf.setTextColor(...c); }, larg = t => pdf.getTextWidth(t), linha = (x1, y1, x2, y2, c, e) => { pdf.setDrawColor(...(c || CERT.fio)); pdf.setLineWidth(e || .6); pdf.line(x1, y1, x2, y2); };
  const rotulo = (t, px, py) => { f('SansB', 6.8, CERT.claro); pdf.text(lp(t).toUpperCase(), px, py, { charSpace: 1.1 }); };
  // texto corrido com trechos em negrito; devolve o y depois da última linha
  const corrido = (tr, px, py, lg, s, des) => { const ps = tr.flatMap(([t, b]) => lp(t).split(/\s+/).filter(Boolean).map(t => { f(b ? 'SansB' : 'Sans', s); return { t, b, w: larg(t) }; })); f('Sans', s); const esp = larg(' '), lin = [[]]; let n = 0;
    ps.forEach(p => { const u = lin[lin.length - 1]; if (u.length && n + esp + p.w > lg) { lin.push([p]); n = p.w; } else { n += (u.length ? esp : 0) + p.w; u.push(p); } });
    if (des) lin.forEach((l, i) => { let cx = px; l.forEach(p => { f(p.b ? 'SansB' : 'Sans', s, CERT.texto); pdf.text(p.t, cx, py + i * s * 1.62); cx += p.w + esp; }); }); return py + lin.length * s * 1.62; };
  const rodape = () => { pdf.setFillColor(...CERT.verde); pdf.rect(0, H - 9, W, 9, 'F'); pdf.setFillColor(...CERT.claro); pdf.rect(0, H - 9, FX, 9, 'F'); };
  const itens = b => String(b.i || '').split('\n').map(t => lp(t).trim()).filter(Boolean), bl = (x.blocos || []).filter(b => b.t || itens(b).length);
  x.pessoas.forEach(p => {
    /* frente */
    pdf.addPage('a4', 'landscape'); const nm = lp(p.nome).trim(), px = FX + 50, lg = W - 50 - px;
    // faixa lateral com arcos largos, no desenho circular da logomarca
    pdf.setFillColor(...CERT.verde); pdf.rect(0, 0, FX, H, 'F'); pdf.saveGraphicsState(); pdf.rect(0, 0, FX, H, null); pdf.clip(); pdf.discardPath();
    [[262, CERT.meio], [204, CERT.claro], [146, CERT.meio], [88, CERT.verde]].forEach(([z, c]) => { pdf.setFillColor(...c); pdf.circle(0, H, z, 'F'); }); pdf.restoreGraphicsState();
    pdf.addImage(logo, 'PNG', W - 50 - 146, 44, 146, 34.7, 'logo', 'FAST');
    f('Kanit', 50, CERT.verde); pdf.text('Certificado', px - 3, 144); f('Sans', 11.5, CERT.suave); pdf.text(x.abertura || 'Certificamos que', px, 192);
    let s = 32; for (; s > 14; s -= .5) { f('Kanit', s, CERT.claro); if (larg(nm) <= lg) break; } pdf.text(nm, px - 1, 228);
    s = 12.5; while (s > 9 && corrido(x.trechos, px, 260, lg, s) > 370) s -= .25; const y = corrido(x.trechos, px, 260, lg, s, true);
    f('Sans', 10.5, CERT.suave); if (x.cidadeData) pdf.text(lp(x.cidadeData), px, y + 14);
    // assinaturas: participante e instrutor
    const rt = x.rt && !mesmoNome(x.rt.nome, x.instrutor.nome) ? x.rt : null, la = rt ? 180 : 246, ay = 484, a1 = px, a2 = rt ? px + (lg - la) / 2 : W - 50 - la, bloco = (ax, nome, linhas) => { linha(ax, ay, ax + la, ay, CERT.texto, .7); let z = 10.5; for (; z > 5.5; z -= .25) { f('SansB', z, CERT.texto); if (larg(lp(nome)) <= la) break; } pdf.text(lp(nome), ax + la / 2, ay + 14, { align: 'center' }); f('Sans', 8.5, CERT.suave);
      // RG e CPF que não cabem juntos ficam um em cada linha; com muitas linhas, elas se aproximam para nada ser cortado
      const ls = linhas.filter(Boolean).flatMap(t => /^RG .* · CPF /.test(t) && larg(lp(t)) > la ? t.split(' · ') : [t]).flatMap(t => pdf.splitTextToSize(lp(t), la)), pa = ls.length > 7 ? 9.4 : 11;
      ls.slice(0, 9).forEach((t, i) => pdf.text(t, ax + la / 2, ay + 26 + i * pa, { align: 'center' })); };
    const firma = (src, ax, id) => { if (!src) return; const im = pdf.getImageProperties(src), k = Math.min(Math.min(170, la) / im.width, 58 / im.height); pdf.addImage(src, 'PNG', ax + la / 2 - im.width * k / 2, ay + 3 - im.height * k, im.width * k, im.height * k, id, 'FAST'); };
    firma(x.assinatura || (x.rt && !rt ? x.assRt : ''), a2, 'assinatura'); if (rt) firma(x.assRt, W - 50 - la, 'assinaturaRT');
    bloco(a1, nm, ['Participante', [p.rg && 'RG ' + p.rg, p.cpf && 'CPF ' + p.cpf].filter(Boolean).join(' · ')]); bloco(a2, x.instrutor.nome || '', (x.rt && !rt ? ['Instrutor e responsável técnico'] : []).concat(x.instrutor.linhas));
    if (rt) bloco(W - 50 - la, rt.nome, ['Responsável técnico'].concat(credInstr(rt), linDoc(rt)));
    /* verso */
    pdf.addPage('a4', 'landscape'); rodape(); f('Kanit', 26, CERT.verde); pdf.text(bl.length ? 'Conteúdo programático' : 'Dados do treinamento', M - 1, 64); pdf.addImage(logo, 'PNG', W - M - 101, 42, 101, 24, 'logo', 'FAST');
    let tt = lp(x.titulo); f('Sans', 10.5, CERT.suave); pdf.text(pdf.splitTextToSize(tt, 640)[0], M, 87); linha(M, 101, W - M, 101);
    const dados = [['Período', x.periodo], ['Carga horária', x.carga], ['Local', x.local], ['Validade', x.validade]].filter(d => d[1]), lgD = (W - 2 * M) / 4;
    dados.forEach(([a, b], i) => { rotulo(a, M + i * lgD, 116); f('SansB', 10, CERT.texto); pdf.text(pdf.splitTextToSize(lp(b), lgD - 12).slice(0, 2), M + i * lgD, 130); }); linha(M, 148, W - M, 148);
    // conteúdo em duas colunas equilibradas: cada bloco fica inteiro; bloco único longo é dividido entre as colunas
    const topo = 170, fim = 496, gap = 40, lc = (W - 2 * M - gap) / 2;
    const alt = (b, z) => { f('SansB', z); let h = b.t ? pdf.splitTextToSize(lp(b.t + (b.c ? ' · ' + b.c : '')), lc).length * z * 1.35 + z * .45 : 0; f('Sans', z); itens(b).forEach(t => { h += pdf.splitTextToSize(t, lc - 11).length * z * 1.36 + z * .28; }); return h + z * .9; };
    let partes = bl; if (bl.length === 1 && itens(bl[0]).length > 5) { const it = itens(bl[0]), m = Math.ceil(it.length / 2); partes = [{ t: bl[0].t, c: bl[0].c, i: it.slice(0, m).join('\n') }, { t: '', i: it.slice(m).join('\n') }]; }
    const divide = z => { const hs = partes.map(b => alt(b, z)), tot = hs.reduce((a, b) => a + b, 0); let best = [Infinity, partes.length], a = 0; for (let k = 1; k <= partes.length; k++) { a += hs[k - 1]; const m = Math.max(a, tot - a); if (m < best[0]) best = [m, k]; } return best; };
    let z = 10.5; while (z > 5.5 && divide(z)[0] > fim - topo) z -= .25; const corte = divide(z)[1];
    [partes.slice(0, corte), partes.slice(corte)].forEach((col, c) => { const px = M + c * (lc + gap); let y = topo + z * .4; if (c && bl.length === 1 && partes.length === 2 && partes[0].t) y += z * 1.8;
      col.forEach(b => { if (b.t) { f('SansB', z, CERT.verde); pdf.splitTextToSize(lp(b.t + (b.c ? ' · ' + b.c : '')), lc).forEach(t => { pdf.text(t, px, y); y += z * 1.35; }); y += z * .45; }
        itens(b).forEach(t => { f('Sans', z, CERT.texto); pdf.setFillColor(...CERT.claro); pdf.circle(px + 2, y - z * .32, 1.3, 'F'); pdf.splitTextToSize(t, lc - 11).forEach(l => { pdf.text(l, px + 11, y); y += z * 1.36; }); y += z * .28; }); y += z * .9; }); });
    linha(M, 508, W - M, 508); f('SansB', 9, CERT.texto); pdf.text(pdf.splitTextToSize(nm, 300)[0], M, 524);
    f('SansB', 8, CERT.verde); pdf.text(ROMSEG[0], W - M, 524, { align: 'right' }); f('Sans', 7.5, CERT.suave); pdf.text(ROMSEG[1], W - M, 535, { align: 'right' });
  });
  pdf.deletePage(1); pdf.save(x.arquivo);
}
const dataCert = (cidade, iso) => { if (!dataOk(iso)) return ''; const [an, me, di] = iso.split('-').map(Number), mes = MESES_EXT[me - 1].toLowerCase(); return `${cidade ? cidade + ', ' : ''}${di === 1 ? '1º' : di} de ${mes} de ${an}.`; };
/* assinatura do responsável técnico: a que ele cadastrou em Minha assinatura, entregue pelo servidor só para certificado. Sem ela, a linha sai em branco */
async function assRT(a) {
  if (!navigator.onLine || !(S.versaoServ >= 40)) return '';
  if (S.registros.some(x => x._pendente)) { await sincronizar(); await esperarSync(); }
  try { const b = await call('Buscando assinatura…', 'assinaturaResponsavel', S.token, a); return b ? 'data:image/png;base64,' + b : ''; } catch (e) { return ''; }
}
async function pdfCert(r, quem, minha, igual) {
  busy(true, 'Gerando certificados…');
  try {
    const d = r.dados, sn = (igual && d.snap) || fotoCert(r), c = sn.c, ins = sn.ins, e = empresa(r.empresa) || {}, ch = +d.carga, cht = Number.isInteger(ch) ? `${String(ch).padStart(2, '0')} (${extenso(ch)})` : String(d.carga).replace('.', ',');
    // na reimpressão, só assina o que já tinha saído com essa assinatura
    const srt = sn.rt && (!igual || sn.rt.ass) ? await assRT({ turma: r.id }) : ''; pdfCert.rt = !!srt;
    const tit = (igual && c.nomeCert) || c.nome || d.curso;   // reimpressão sai igual ao que foi emitido
    await geraCert({ arquivo: arqTr(quem.length === 1 ? 'Certificado_' + quem[0].nome : 'Certificados', r), abertura: 'A Romseg certifica que', titulo: tit, pessoas: quem.map(p => ({ nome: p.nome, rg: !sn.td || sn.td.rg ? p.rg : '', cpf: !sn.td || sn.td.cpf ? p.cpf : '' })), assinatura: minha,
      trechos: [['colaborador(a) da empresa', 0], [(e.razao || nomeEmp(e)) + ',', 1]].concat(e.cnpj ? [['inscrita no CNPJ', 0], [e.cnpj + ',', 1]] : []).concat([[c.texto || 'concluiu o treinamento de', 0], [tit + ',', 1], [`com carga horária de ${cht} horas/aula${d.dataFim ? `, realizado de ${fmtD(d.data)} a ${fmtD(d.dataFim)}` : ''}.`, 0]]),
      periodo: d.dataFim && d.dataFim !== d.data ? `${fmtD(d.data)} a ${fmtD(d.dataFim)}` : fmtD(d.data), carga: `${String(d.carga).replace('.', ',')} horas`, local: sn.semLocal ? '' : d.local, validade: sn.venc ? fmtD(sn.venc) : '', blocos: c.blocos, cidadeData: dataCert(d.cidade, fimTr(d)),
      rt: sn.rt, assRt: srt, instrutor: { nome: ins.nome, linhas: String(ins.papel || '').split('\n').concat(credInstr(ins, ins.papel), [[ins.rg && 'RG ' + ins.rg, ins.cpf && 'CPF ' + ins.cpf].filter(Boolean).join(' · ')]) } });
    toast(`${quem.length} certificado(s) gerado(s)${minha ? '' : '. A assinatura do instrutor fica em branco para assinar'}`, 6000); return true;
  } catch (x) { toast(x.message || 'Erro ao gerar os certificados', 6000); return false; } finally { busy(false); }
}
/* certificados do treinamento da CIPA, no mesmo modelo */
async function certCipa(d) {
  busy(true, 'Gerando certificados…');
  try {
    const tr = d.treino, e = empresa(S.empresaId) || {}, ps = membrosCipa(d).filter(m => tr.presentes[m.nome]), quemAss = String(tr.instrutor || '').trim(), sig = quemAss ? (await assDocCipa('certificados', [quemAss], JSON.stringify([d.gestao, e.razao || nomeEmp(e), ps.map(m => m.nome), tr.ini, tr.fim, tr.carga, tr.local, tr.conteudo, tr.instrutor, (d.edital || {}).cidade])))[quemAss] || '' : '', ins = instrPorNome(tr.instrutor), varios = tr.fim && tr.fim !== tr.ini, srt = d.id ? await assRT({ processo: d.id }) : '';
    await geraCert({ arquivo: nomeArq('Certificados_CIPA', d), titulo: 'Treinamento para membros da CIPA – Comissão Interna de Prevenção de Acidentes e de Assédio (NR-5)', pessoas: ps.map(m => ({ nome: m.nome })),
      assinatura: sig,
      trechos: [['participou do', 0], ['Treinamento para membros da CIPA', 1], ['– Comissão Interna de Prevenção de Acidentes e de Assédio, conforme a NR-5, realizado ' + (varios ? `de ${fmtD(tr.ini)} a ${fmtD(tr.fim)}` : 'em ' + fmtD(tr.ini)) + ', com carga horária de', 0], [`${tr.carga} horas,`, 1], ['na empresa', 0], [`${e.razao || nomeEmp(e)}${d.primeira ? '' : ' – Gestão ' + d.gestao}.`, 1]],
      periodo: varios ? `${fmtD(tr.ini)} a ${fmtD(tr.fim)}` : fmtD(tr.ini), carga: tr.carga ? tr.carga + ' horas' : '', cidadeData: dataCert((d.edital || {}).cidade, varios ? tr.fim : tr.ini),
      blocos: [{ t: '', i: String(tr.conteudo || '').split('\n').map(t => { t = t.trim().replace(/^[a-z]\)\s*/i, '').replace(/[;.]$/, ''); return t.charAt(0).toUpperCase() + t.slice(1); }).join('\n') }],
      rt: respTec('cipa'), assRt: srt, instrutor: { nome: tr.instrutor || '', linhas: ['Instrutor(a)'].concat(String(ins.papel || '').split('\n').filter(t => !/^\s*instrutor(a|\(a\))?\s*$/i.test(t)), credInstr(ins, ins.papel), linDoc({ rg: docInsCipa(tr).rg && ins.rg, cpf: docInsCipa(tr).cpf && ins.cpf })) } });
    toast(`${ps.length} certificado(s) gerado(s)`, 5000); return true;
  } catch (x) { toast(x.message || 'Erro ao gerar os certificados', 6000); return false; } finally { busy(false); }
}

/* ===================== MENSAGENS =====================
   Conversa direta entre duas pessoas da equipe. O servidor só entrega o que a pessoa enviou ou recebeu.
   Ficam em kv 'conv:<usuário>', separadas dos registros; sem internet, a mensagem espera na fila (novas) e vai depois. */
const convD = () => S.conv && S.conv.dono === (S.user || {}).id ? S.conv : { msgs: {}, novas: [], lidas: {}, apagar: [], desde: '' };
async function abreConv() { if (!S.user || ehCliente()) return convD(); if (!S.conv || S.conv.dono !== S.user.id) { const id = S.user.id, c = Object.assign({ msgs: {}, novas: [], lidas: {}, apagar: [], desde: '' }, await kv.get('conv:' + id), { dono: id }); if (S.user && S.user.id === id && (!S.conv || S.conv.dono !== id)) S.conv = c; } return convD(); }
const guardaConv = () => S.token && S.conv && S.conv.dono === (S.user || {}).id ? kv.set('conv:' + S.conv.dono, S.conv) : null;
const comQuem = m => m.de === S.user.id ? m.para : m.de;
const convCom = id => Object.values(convD().msgs).filter(m => comQuem(m) === id).sort((a, b) => a.quando.localeCompare(b.quando) || a.id.localeCompare(b.id));
const temMsg = m => !!(m.texto || m.anexo), resMsg = m => m.texto ? m.texto.replace(/\s+/g, ' ') : m.anexo ? 'Arquivo: ' + m.anexo.nome : 'mensagem apagada';
const ultMsg = id => convCom(id).pop();
const nNovas = id => Object.values(convD().msgs).filter(m => m.para === (S.user || {}).id && !m.lida && temMsg(m) && (!id || m.de === id)).length;
/* a equipe, com quem falou por último em cima; quem saiu continua na lista se houver conversa */
function pessoasMsg() { const u = {}; Object.values(convD().msgs).forEach(m => { const k = comQuem(m); if (!u[k] || m.quando > u[k]) u[k] = m.quando; });
  return S.usuarios.filter(x => x.id !== (S.user || {}).id && x.perfil !== 'Cliente' && (x.ativo === 'Sim' || u[x.id])).sort((a, b) => (u[b.id] || '').localeCompare(u[a.id] || '') || a.nome.localeCompare(b.nome, 'pt-BR')); }
let CONV = '', msgRoda = false, msgDenovo = false, msgUlt = 0;
const naConv = () => VIEW === telaMsg;
/* com as mensagens abertas, procura novidade a cada 8 segundos; no resto do portal, a cada 30; com o portal em segundo plano, a cada minuto */
function relogioMsg() { const n = Date.now() - msgUlt; if (n >= (document.hidden ? 59000 : naConv() ? 7000 : 29000) || (convD().novas.length && !document.hidden)) trocaMsg(); }
async function trocaMsg() {
  if (!S.token || !S.user || ehCliente() || !navigator.onLine || !(S.versaoServ >= 32)) return; if (msgRoda) { msgDenovo = true; return; }
  msgRoda = true; msgUlt = Date.now();
  const longe = document.hidden || !document.hasFocus();   // em outra aba, minimizado ou atrás de outra janela
  try {
    const presas = new Set(S.fila.filter(f => f.tipo === 'midia').map(f => f.chave));   // a mensagem só vai depois que o arquivo dela chegou
    const c = await abreConv(), dono = c.dono, novas = c.novas.filter(m => !m.anexo || !presas.has(m.anexo.chave)).slice(0, 50), lidas = Object.assign({}, c.lidas), apagar = c.apagar.slice(0, 50), antes = nNovas(), r = await api('conversas', S.token, { desde: c.desde, novas: novas.map(m => ({ id: m.id, para: m.para, texto: m.texto, anexo: m.anexo })), lidas, apagar });
    if (!S.token || !S.conv || S.conv.dono !== dono) return;   // saiu ou trocou de usuário enquanto esperava
    const chegou = r.msgs.filter(m => m.para === dono && !m.lida && temMsg(m) && !c.msgs[m.id]), foi = new Set(novas.map(m => m.id));
    c.novas = c.novas.filter(m => !foi.has(m.id)); c.apagar = c.apagar.filter(x => !apagar.includes(x)); Object.keys(lidas).forEach(k => { if (c.lidas[k] === lidas[k]) delete c.lidas[k]; });
    r.msgs.forEach(m => { const a = c.msgs[m.id]; if (a && a.lida && !m.lida) m.lida = a.lida; if (c.apagar.includes(m.id)) { m.texto = ''; m.anexo = null; } c.msgs[m.id] = m; });
    r.falhas.forEach(f => { const m = novas.find(x => x.id === f.id); if (m) { c.msgs[m.id] = Object.assign({}, m, { erro: f.erro }); toast(f.erro, 5000); } });
    c.desde = r.desde; if (naConv() && CONV && !document.hidden) leuConv(CONV); await guardaConv();
    if (r.msgs.length || novas.length || r.falhas.length) { pintaNMsg(); if (naConv()) { listaMsg(); fioMsg(); } else if (VIEW === mural && !SUJO && nNovas() !== antes) { const y = window.scrollY; mural(); window.scrollTo(0, y); } }
    if (chegou.length) { if (longe) avisaMsg(chegou); else { const f = chegou.filter(m => !(naConv() && m.de === CONV)); if (f.length) { toast('Mensagem nova de ' + [...new Set(f.map(m => nomeUsr(m.de)))].join(', '), 6000); bipe(); } } }
    if (Object.keys(c.lidas).length) msgDenovo = true;
  } catch (e) { /* sem conexão ou servidor ocupado: tenta de novo no próximo ciclo; a sessão expirada é tratada na sincronização */ }
  finally { msgRoda = false; if (msgDenovo) { msgDenovo = false; setTimeout(trocaMsg, 400); } }
}
function pintaNMsg() { const el = $('#nMsg'), n = nNovas(); if (el) { el.textContent = n; el.hidden = !n; } }
async function avisaMsg(l) {   // aviso do aparelho, só com o nome de quem mandou: o texto não aparece na tela bloqueada
  const nomes = [...new Set(l.map(m => nomeUsr(m.de)))].join(', '); bipe();
  return mostraAviso('Mensagem de ' + nomes, l.length === 1 ? 'Você tem uma mensagem nova.' : `Você tem ${l.length} mensagens novas.`);
}
/* devolve '' se o aparelho aceitou mostrar, ou o motivo */
async function mostraAviso(tit, body) {
  if (!('Notification' in window)) return 'sem'; if (Notification.permission !== 'granted') return Notification.permission;
  const o = { body, icon: 'img/icon-192.png', tag: 'romseg-msg', renotify: true };
  try { const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null; if (reg && reg.active) await reg.showNotification(tit, o); else { const n = new Notification(tit, { body, icon: o.icon, tag: o.tag }); n.onclick = () => { window.focus(); n.close(); }; } return ''; } catch (e) { return 'erro'; }
}
/* som curto; o navegador só deixa tocar depois que a pessoa usou a página */
let somMsg = null;
function bipe() { try { somMsg = somMsg || new (window.AudioContext || window.webkitAudioContext)(); if (somMsg.state === 'suspended') somMsg.resume().catch(() => { }); const t = somMsg.currentTime, o = somMsg.createOscillator(), g = somMsg.createGain(); o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1175, t + .12); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.18, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .32); o.connect(g).connect(somMsg.destination); o.start(t); o.stop(t + .34); } catch (e) { } }
/* liga os avisos (se ainda não foram liberados), manda um de teste e diz o que conferir quando ele não aparece */
async function testaAviso() {
  let r = 'sem'; if ('Notification' in window) { if (Notification.permission === 'default') try { await Notification.requestPermission(); } catch (e) { } r = await mostraAviso('Portal ROMSEG', 'Teste: os avisos de mensagem estão funcionando.'); } bipe();
  const li = l => `<ol style="padding-left:20px;margin:8px 0 0">${l.map(x => `<li style="margin:6px 0">${x}</li>`).join('')}</ol>`, ios = /iPhone|iPad/.test(navigator.userAgent);
  const tx = r === '' ? `<p>Mandamos um aviso de teste agora. <b>Apareceu na tela do aparelho?</b></p><p>Se apareceu, está pronto. Se não apareceu, o navegador liberou, mas o aparelho está segurando os avisos:</p>${li(['<b>Windows:</b> Configurações › Sistema › Notificações. Ligue as notificações, ligue a do <b>Google Chrome</b> e desligue o “Não incomodar”.', '<b>Celular Android:</b> Configurações › Apps › Chrome (ou Portal ROMSEG) › Notificações. Deixe permitido.'])}<p style="margin-top:12px">Depois, toque em Testar de novo.</p>`
    : r === 'denied' ? `<p><b>Os avisos estão bloqueados para este site.</b></p>${li(['Toque no ícone que fica à esquerda do endereço do site.', 'Abra as permissões e mude <b>Notificações</b> para <b>Permitir</b>.', 'Recarregue a página e toque em Testar aviso.'])}`
    : r === 'default' ? '<p>A permissão não foi confirmada. Toque em Testar de novo e escolha <b>Permitir</b>.</p>'
    : r === 'sem' ? `<p><b>Este navegador não mostra avisos.</b></p><p>${ios ? 'No iPhone, instale o portal: no Safari, toque em Compartilhar › Adicionar à Tela de Início e abra por lá.' : 'Use o Google Chrome atualizado.'}</p>` : '<p>O aparelho não deixou mostrar o aviso. Recarregue a página e teste de novo.</p>';
  dialogo(`<h3 style="margin-top:0">Avisos de mensagem</h3>${tx}<p class="hint">O aviso chega em até 1 minuto, com o portal aberto em outra aba, minimizado ou atrás de outra janela. Com o portal fechado, ele não chega.</p><div class="dlgbar"><button id="avF">Fechar</button><button class="pri" id="avT">Testar de novo</button></div>`, fim => { $('#avF').onclick = () => { fim(); if (naConv()) { const t = $('#msP'); if (t) t.textContent = rotAviso(); } }; $('#avT').onclick = () => { fim(); testaAviso(); }; });
}
const rotAviso = () => 'Notification' in window && Notification.permission === 'granted' ? 'Testar aviso' : 'Avisar neste aparelho';
/* marca como lidas as mensagens da conversa aberta */
function leuConv(id) { const c = convD(), l = Object.values(c.msgs).filter(m => m.de === id && m.para === S.user.id && !m.lida); if (!l.length) return false; c.lidas[id] = l.reduce((a, m) => m.quando > a ? m.quando : a, c.lidas[id] || ''); l.forEach(m => { m.lida = new Date().toISOString(); }); return true; }
const horaMsg = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), diaMsg = t => { const d = diaLocal(t), n = difDias(d, hoje()); return n === 0 ? 'Hoje' : n === 1 ? 'Ontem' : fmtD(d); };
async function mensagens(id) {
  if (!(S.versaoServ >= 32)) return toast('Para usar as mensagens, atualize antes o servidor (Código.gs, versão 32).', 6000);
  await abreConv(); CONV = id || ''; telaMsg(); trocaMsg();
}
function telaMsg() {
  VIEW = telaMsg; SUJO = false; menu('msg'); $('#empTopo').textContent = 'Mensagens'; const p = CONV && S.usuarios.find(x => x.id === CONV); if (!p) CONV = '';
  if ($('#msT') && $('#msT').dataset.c === CONV && $('#msR')) { listaMsg(); return fioMsg(); }   // atualização de fundo: não mexe no que está sendo escrito
  $('#view').innerHTML = `<div class="cab ${CONV ? 'so-desk' : ''}"><div><small>Conversa direta com a equipe</small><h1>Mensagens</h1></div><div class="cbtns"><button id="msP">${rotAviso()}</button></div></div>
   <div class="msg ${CONV ? 'aberta' : ''}"><div class="msl" id="msL"></div><div class="msc">${p ? `<div class="mst"><button class="sm so-cel" id="msV" aria-label="Voltar às conversas"><em class="i i-volta"></em></button><b>${esc(p.nome)}</b><span class="hint">${esc(p.perfil)}</span></div><div class="msf" id="msF" role="log" aria-live="polite"></div>
    ${p.ativo === 'Sim' ? `<div id="msX" class="msx"></div><form class="mse" id="msR">${S.versaoServ >= 34 ? '<label class="btn" title="Anexar arquivo"><em class="i i-clipe"></em><input type="file" id="msA" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" aria-label="Anexar arquivo" hidden></label>' : ''}<textarea id="msT" data-c="${esc(CONV)}" rows="1" maxlength="2000" placeholder="Escreva para ${esc(p.nome.split(' ')[0])}" aria-label="Mensagem para ${esc(p.nome)}">${esc(RASM[CONV] || '')}</textarea><button class="pri">Enviar</button></form>` : '<p class="hint" style="padding:12px 16px;margin:0">Esta pessoa não usa mais o portal.</p>'}` : '<div class="empty" style="border:0">Escolha uma pessoa para conversar.<br>Só você e ela veem as mensagens no portal.</div>'}</div></div>`;
  listaMsg(); $('#msP').onclick = testaAviso;
  if (!p) return window.scrollTo(0, 0);
  if (leuConv(CONV)) { guardaConv(); pintaNMsg(); trocaMsg(); } listaMsg(); fioMsg(true); if ($('#msV')) $('#msV').onclick = () => { CONV = ''; telaMsg(); };
  const t = $('#msT'); if (!t) return; const alt = () => { t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight + 2) + 'px'; }; alt();
  t.oninput = () => { RASM[CONV] = t.value; alt(); }; t.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover:hover)').matches) { e.preventDefault(); envia(); } };   // no celular, Enter pula linha
  const pilha = ANXM[CONV] = ANXM[CONV] || [], fila = () => { $('#msX').innerHTML = pilha.map((a, i) => `<span class="chip">${esc(a.nome)} <button type="button" class="lnk dan" data-xa="${i}" aria-label="Retirar ${esc(a.nome)}">✕</button></span>`).join(''); $$('#msX [data-xa]').forEach(b => b.onclick = () => { pilha.splice(+b.dataset.xa, 1); fila(); }); }; fila();
  if ($('#msA')) $('#msA').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) { if (pilha.length >= 10) { toast('São até 10 arquivos por vez.'); break; }
    const ext = (f.name.split('.').pop() || '').toLowerCase(), img = /^image\//.test(f.type), mime = img ? 'image/jpeg' : MIME_MSG[ext]; if (!mime) { toast(`${f.name}: use imagem, PDF, Word ou Excel.`, 5000); continue; } if (!img && f.size > 10e6) { toast(`${f.name}: o arquivo precisa ter até 10 MB.`, 5000); continue; }
    busy(true, 'Preparando arquivo…'); try { pilha.push({ nome: img ? f.name.replace(/\.[^.]+$/, '').slice(0, 80) + '.jpg' : f.name.slice(-90), mime, b64: img ? await prepararFoto(f) : await lerB64(f) }); } catch (x) { toast(x.message || 'Não foi possível ler o arquivo.', 5000); } finally { busy(false); } } if ($('#msX')) fila(); };
  let mandando = false;
  const envia = async () => { const x = t.value.trim(); if ((!x && !pilha.length) || mandando) return; mandando = true; const c = convD(), para = CONV, l = pilha.splice(0), nova = (texto, anexo) => c.novas.push({ id: 'm' + novoToken().slice(0, 24), de: S.user.id, para, texto, anexo, quando: new Date().toISOString(), lida: '' }); fila();
    try { if (!l.length) nova(x, null); for (let i = 0; i < l.length; i++) nova(i ? '' : x, { chave: await guardarMidia(l[i].b64, l[i].mime, 'msg:' + S.user.id + ':' + para, l[i].nome), nome: l[i].nome, mime: l[i].mime }); if (l.length) sincronizar(); } finally { mandando = false; } if (CONV !== para || !$('#msF')) { guardaConv(); return trocaMsg(); } t.value = ''; delete RASM[CONV]; alt(); guardaConv(); listaMsg(); fioMsg(true); t.focus(); trocaMsg(); };
  $('#msR').onsubmit = e => { e.preventDefault(); envia(); }; if (matchMedia('(hover:hover)').matches) t.focus(); window.scrollTo(0, 0);
}
const RASM = {}, ANXM = {}, IMGM = {};   // o que está sendo escrito, os arquivos escolhidos e as imagens já abertas
const MIME_MSG = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
async function imgsMsg() { const f = $$('#msF [data-mi]').filter(i => !i.src).map(i => i.dataset.mi), ch = [...new Set(f)]; if (!ch.length) return; const m = await obterMidias(ch); Object.assign(IMGM, m); const box = $('#msF'); if (!box) return; const fim = box.scrollHeight - box.scrollTop - box.clientHeight < 80; $$('#msF [data-mi]').forEach(i => { const k = i.dataset.mi; if (!i.src && IMGM[k]) { i.onload = () => { if (fim) box.scrollTop = box.scrollHeight; }; i.src = IMGM[k]; i.hidden = false; } }); }
function listaMsg() {
  const box = $('#msL'); if (!box) return; const c = convD(), l = pessoasMsg();
  box.innerHTML = l.map(p => { const w = c.novas.filter(m => m.para === p.id).pop(), m = w || ultMsg(p.id), n = nNovas(p.id); return `<button class="${p.id === CONV ? 'on' : ''}" data-cv="${esc(p.id)}" ${p.id === CONV ? 'aria-current="true"' : ''}><i class="msi">${esc(p.nome.trim().slice(0, 1).toUpperCase())}</i><span><b>${esc(p.nome)}</b><small>${m ? (m.de === S.user.id ? 'Você: ' : '') + esc(resMsg(m).slice(0, 60)) : esc(p.perfil)}</small></span>${n ? `<em class="n">${n}</em>` : m ? `<small class="msh">${diaMsg(m.quando) === 'Hoje' ? horaMsg(m.quando) : diaMsg(m.quando).slice(0, 5)}</small>` : ''}</button>`; }).join('') || '<div class="empty" style="border:0">Ainda não há outras pessoas na equipe.</div>';
  $$('#msL [data-cv]').forEach(b => b.onclick = () => { CONV = b.dataset.cv; telaMsg(); });
}
function fioMsg(fim) {
  const box = $('#msF'); if (!box) return; const c = convD(), l = convCom(CONV).concat(c.novas.filter(m => m.para === CONV).map(m => Object.assign({ espera: true }, m))), noFim = fim || box.scrollHeight - box.scrollTop - box.clientHeight < 80; let dia = '';
  const txt = t => esc(t).replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`).replace(/\n/g, '<br>');
  box.innerHTML = l.map(m => { const d = diaMsg(m.quando), eu = m.de === S.user.id, cab = d !== dia ? `<div class="msd">${d}</div>` : ''; dia = d;
    return cab + `<div class="msb ${eu ? 'eu' : ''}"><div>${m.anexo ? `<button type="button" class="msan lnk" data-av="${esc(m.anexo.chave)}" data-an="${esc(m.anexo.nome)}">${/^image/.test(m.anexo.mime) ? `<img data-mi="${esc(m.anexo.chave)}" ${IMGM[m.anexo.chave] ? `src="${IMGM[m.anexo.chave]}"` : 'hidden'} alt="">` : ''}<span><em class="i i-${/^image/.test(m.anexo.mime) ? 'imagem' : 'doc'}"></em> ${esc(m.anexo.nome)}</span></button>` : ''}${m.texto ? txt(m.texto) : m.anexo ? '' : '<i>Mensagem apagada</i>'}</div><small>${horaMsg(m.quando)}${eu && temMsg(m) ? ' · ' + (m.erro ? `<b class="late">não enviada</b>` : m.espera ? (navigator.onLine ? 'enviando' : 'espera a internet') : m.lida ? 'lida' : 'enviada') : ''}${eu && temMsg(m) && !m.espera ? ` · <button class="lnk" data-am="${esc(m.id)}">apagar</button>` : ''}</small></div>`; }).join('') || '<div class="empty" style="border:0">Nenhuma mensagem ainda.</div>';
  $$('#msF [data-am]').forEach(b => b.onclick = async () => { if (!(await confirma('Apagar esta mensagem para vocês dois? A outra pessoa pode já ter lido.', 'Apagar'))) return; const m = c.msgs[b.dataset.am]; if (!m) return; if (m.erro) delete c.msgs[m.id]; else { m.texto = ''; m.anexo = null; c.apagar.push(m.id); } guardaConv(); listaMsg(); fioMsg(); trocaMsg(); });
  if (noFim) box.scrollTop = box.scrollHeight; imgsMsg().catch(() => { });
}

/* ===================== TAREFAS POR ETAPAS (PGR) =====================
   Cada tarefa segue as etapas do modelo. O prazo de uma etapa conta a partir do fim da anterior.
   Registros: "tarefa" (etapas, observações, anexos), "pgrcampo" (formulário de campo, um por setor/função)
   e "pgrcliente" (o que o cliente preenche pelo link; só o servidor grava). */
const MODELOS_TAR = { pgr: { nome: 'PGR', etapas: [
  { k: 'solic', nome: 'Solicitação de visita', dias: 2 }, { k: 'visita', nome: 'Visita técnica em campo', dias: 7 }, { k: 'formcli', nome: 'Formulário preenchido pelo cliente', dias: 7 },
  { k: 'psico', nome: 'Questionário psicossocial', dias: 10 }, { k: 'elab', nome: 'Elaboração do documento', dias: 15 }, { k: 'aprov', nome: 'Aprovação', dias: 3 }] } };
const AVISO_TAR = 3;   // avisa no mural quando faltam até tantos dias
/* tipos criados pelo administrador: registro com dados.k = 'modelo', empresa '*'. Cada processo guarda uma cópia do tipo (dados.modelo):
   mudar o tipo depois não altera os processos já criados */
const modelosProc = () => S.registros.filter(r => r.modulo === 'tarefa' && !r.excluido && r.dados.k === 'modelo' && !r.dados.pgr).sort((a, b) => a.dados.nome.localeCompare(b.dados.nome, 'pt-BR'));
/* PGR criado antes da etapa "Solicitação de visita": ela aparece se a visita ainda não foi feita */
const PGR_ID = 'modelo-pgr', pgrAtual = () => { const r = S.registros.find(x => x.id === PGR_ID && !x.excluido); return r ? r.dados : MODELOS_TAR.pgr; };   // etapas do PGR: as editadas pelo administrador ou as padrão
/* etapas do PGR com função própria no portal: mudam de nome, ordem, prazo e responsável, mas não saem; a aprovação é sempre a última */
const PGR_FIXAS = { visita: 'com os check lists de riscos e de riscos psicossociais', formcli: 'com o link do formulário do cliente', psico: 'com o questionário dos funcionários', elab: 'com início e término', aprov: 'sempre a última' };
const edVelho = () => { if (S.versaoServ >= 32) return false; toast('Para editar o processo, atualize antes o servidor (Código.gs, versão 32).', 6000); return true; };
const modTar = d => { const m = d.tipo === 'pgr' && d.modelo ? d.modelo : MODELOS_TAR[d.tipo]; if (m && m === d.modelo) return m; if (!m) return d.tipo === 'mod' ? d.modelo : null; const e = d.etapas || {}; return e.solic || (d.status === 'Em andamento' && !(e.visita || {}).fim) ? m : Object.assign({}, m, { etapas: m.etapas.filter(x => x.k !== 'solic') }); };
/* solicitação de visita feita por este processo: quando entra no cronograma, a etapa 1 se conclui sozinha; se a visita for excluída, ela reabre */
const solProc = id => S.registros.filter(x => x.modulo === 'solicitacao' && !x.excluido && x.dados.tarefa === id && !['Cancelada', 'Recusada'].includes(x.dados.status)).sort((a, b) => (b.criado || '').localeCompare(a.criado || ''))[0];
const tarefas = emp => S.registros.filter(r => r.modulo === 'tarefa' && !r.excluido && modTar(r.dados) && empresa(r.empresa) && (!emp || r.empresa === emp));
const partesCli = id => S.registros.filter(r => r.modulo === 'pgrcliente' && !r.excluido && r.dados.tarefa === id).sort((a, b) => (a.dados.parte || 0) - (b.dados.parte || 0));
const formCli = id => { const p = partesCli(id); return p.length && !p[0].dados.parte ? Object.assign({}, p[0].dados, { reg: p[0], funcoes: p.flatMap(x => x.dados.funcoes || []) }) : null; };
const camposPgr = id => S.registros.filter(r => r.modulo === 'pgrcampo' && !r.excluido && r.dados.tarefa === id).sort((a, b) => a.dados.setor.localeCompare(b.dados.setor, 'pt-BR') || a.dados.funcao.localeCompare(b.dados.funcao, 'pt-BR'));
/* dia em que a visita (ou o serviço) deste processo foi confirmada como realizada no cronograma; se a confirmação for desfeita, a etapa reabre */
function visitaFeita(id) { const sl = solProc(id), l = sl && stSol(sl) === 'Alocada' ? alocSol(sl).map(v => v.dados) : []; return l.length && l.every(d => d.status === 'Realizada' || d.status === 'Realizado') ? l.reduce((a, d) => (d.dataFim || d.data) > a ? d.dataFim || d.data : a, '') : ''; }
/* check lists da visita que faltam, depois que ela foi feita. Processo antigo, com a visita concluída à mão e sem questionário aberto pelo portal, não é cobrado */
function faltaVis(r, et) {
  const v = et.find(x => x.k === 'visita'), el = et.find(x => x.k === 'elab'), out = []; if (!v || !v.fim || (el && el.fim)) return out;
  const f = camposPgr(r.id), auto = v.pelo === 'visita', n = nEnt(r.id);
  if (auto && (!f.length || f.some(x => faltaCampo(x.dados).length))) out.push('Falta ' + (f.length ? 'completar' : 'preencher') + ' o check list de levantamento de riscos');
  if ((auto || r.dados.psi) && n < PSI.R.length) out.push('Falta ' + (n ? 'completar' : 'preencher') + ' o check list de riscos psicossociais');
  return out;
}
function etapasTar(r) {
  const d = r.dados, c = formCli(r.id), h = hoje(); let base = d.inicio;
  return modTar(d).etapas.map(e => {
    const x = d.etapas[e.k] || { dias: e.dias }; let fim = x.fim || '', pelo = '';
    if (!fim && c && e.k === 'formcli' && c.status === 'Enviado') { fim = diaLocal(c.enviadoEm); pelo = 'cliente'; }
    if (!fim && e.k === 'solic') { const sl = solProc(r.id); if (sl && stSol(sl) === 'Alocada') { fim = diaLocal(sl.dados.decididoEm || sl.atualizado || sl.criado); pelo = 'cronograma'; } else if ((d.etapas.visita || {}).fim) { fim = d.etapas.visita.fim; pelo = 'cronograma'; } }
    if (!fim && e.k === 'visita') { const v = visitaFeita(r.id); if (v) { fim = v; pelo = 'visita'; } }   // confirmada no cronograma: a etapa se conclui sozinha
    if (!fim && e.k === 'psico' && d.psi && d.psi.fim) { fim = d.psi.fim; pelo = 'psi'; }   // encerrar o questionário conclui a etapa
    let prazo = addDias(base, +x.dias || 0); const ini = base;
    if (!fim && e.k === 'visita') { const sl = solProc(r.id), v = sl && alocSol(sl)[0]; if (v && v.dados.data > prazo) prazo = v.dados.data; }   // visita marcada para depois do prazo: vale a data do cronograma
    base = fim ? (fim > ini ? fim : ini) : prazo > h ? prazo : h;
    return { k: e.k, nome: e.nome, x, fim, pelo, ini, prazo, falta: difDias(h, prazo), avisou: e.k === 'psico' && !fim && c && c.psicoEm ? diaLocal(c.psicoEm) : '' };
  });
}
/* Cada etapa tem um responsável (etapas[k].resp): é ele quem recebe os avisos. Tarefa antiga, sem o campo: vale o técnico da tarefa;
   no questionário, a secretária; na aprovação, o administrador. "tecnico" acompanha o responsável da visita, para os registros antigos. */
const PERF_ET = { solic: ['Administrador'], psico: ['Secretária', 'Administrador'], aprov: ['Administrador'] };
const procVelho = () => !!S.versaoServ && S.versaoServ < 29;   // o servidor antigo só aceita secretária no questionário e administrador na aprovação
const quemEt = k => S.usuarios.filter(u => u.ativo === 'Sim' && (procVelho() || k === 'solic' || (k === 'aprov' && !isAdm()) ? PERF_ET[k] || ['Técnico', 'Administrador'] : ['Técnico', 'Secretária', 'Administrador']).includes(u.perfil)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
const respEt = (r, k) => ((r.dados.etapas[k] || {}).resp) || (PERF_ET[k] ? '' : r.dados.tecnico);
const meuEt = (r, k) => { const q = respEt(r, k); return q ? q === S.user.id : k === 'psico' ? perm().tar === 'psico' : isAdm(); };
const stProc = t => ({ 'Concluída': 'Concluído', 'Cancelada': 'Cancelado', todas: 'Todas as situações' })[t] || t;
const nomeEt = (r, k) => { const q = respEt(r, k); return q ? nomeUsr(q) : k === 'psico' ? 'Secretária' : 'Administrador'; };
const opEt = (k, sel) => { const l = quemEt(k); return (l.some(u => u.id === sel) ? '' : `<option value="">${sel ? esc(nomeUsr(sel)) + ' (escolha outro)' : 'Escolha'}</option>`) + l.map(u => `<option value="${esc(u.id)}" ${u.id === sel ? 'selected' : ''}>${esc(u.nome)}</option>`).join(''); };
const podeEt = (r, k) => isAdm() || meuEt(r, k);   // quem conclui a etapa: o responsável, seja qual for o perfil, ou o administrador
/* sugestão para processo novo: a mesma pessoa do último; no questionário e na aprovação, a primeira do perfil */
function sugereEt(k) {
  const l = quemEt(k), ult = tarefas().slice().sort((a, b) => (b.criado || '').localeCompare(a.criado || '')).map(r => (r.dados.etapas[k] || {}).resp).find(x => x && l.some(u => u.id === x));
  if (ult || !PERF_ET[k]) return ult || '';
  return ((k === 'aprov' || k === 'solic' ? l.find(u => ehAssinaEstab(u.nome)) : l.find(u => u.perfil === 'Secretária')) || l[0] || {}).id || '';
}
const txtPrazo = n => n < 0 ? (n === -1 ? 'Atrasada 1 dia' : `Atrasada ${-n} dias`) : n === 0 ? 'Vence hoje' : n === 1 ? 'Falta 1 dia' : `Faltam ${n} dias`;
/* o que merece aviso no mural, para quem está usando: aprovação, ok do questionário, formulário que chegou,
   trabalho direcionado à pessoa e prazo da etapa atual */
const vistoCli = () => S.vistoCli || (S.vistoCli = (() => { try { return JSON.parse(localStorage.getItem('romseg_formvisto') || '{}'); } catch (e) { return {}; } })());
const nPsi = id => Number((S.psi || {})[id]) || 0;
const txtPsi = r => { const n = nPsi(r.id), t = (r.dados.psi || {}).total; return t ? `${n} de ${t} responderam` : n === 1 ? '1 pessoa respondeu' : n + ' pessoas responderam'; };
const gerProc = () => isAdm() || (perm().tar === 'psico' && S.versaoServ >= 32);   // quem cria e edita processos: o administrador e a secretária
const podePsi = r => isAdm() || perm().tar === 'psico' || meuEt(r, 'psico');   // quem abre, muda o prazo e encerra o questionário
function avisosTar(r) {
  if (r.dados.status !== 'Em andamento') return [];
  const et = etapasTar(r), a = et.find(x => !x.fim), out = [], c = formCli(r.id), ps = et.find(x => x.k === 'psico'), ap = et.find(x => x.k === 'aprov');
  const poe = (nome, cor, txt, k) => out.push({ r, nome, cor, txt, k }), cor = n => n < 0 ? 's-nc' : 's-ab';
  /* visita feita: os dois check lists que ainda faltam continuam avisando quem é responsável por ela */
  if (r.dados.tipo === 'pgr') faltaVis(r, et).forEach(f => { if (meuEt(r, 'visita')) poe('Visita realizada. ' + f, 's-ab', 'Visita em ' + fmtD(et.find(x => x.k === 'visita').fim).slice(0, 5), 'visita'); });
  if (ap && meuEt(r, 'aprov') && ap.x.enviada && !ap.fim) poe('Documento aguardando a sua aprovação', cor(ap.falta), txtPrazo(ap.falta), 'aprov');
  const pi = r.dados.psi;   // questionário aberto pelo portal: a secretária e o responsável acompanham as respostas e o prazo
  if (ps && pi && !ps.fim && (meuEt(r, 'psico') || perm().tar === 'psico')) { const n = difDias(hoje(), pi.prazo);
    poe('Questionário psicossocial: ' + txtPsi(r) + (ps.avisou ? '. O cliente informou que todos responderam' : '') + (n < 0 ? '. Encerrar ou aumentar o prazo' : ''), n < 0 ? 's-nc' : n <= AVISO_TAR || ps.avisou ? 's-ab' : 's-pe', n < 0 ? 'Prazo terminou em ' + fmtD(pi.prazo).slice(0, 5) : 'Prazo até ' + fmtD(pi.prazo).slice(0, 5), 'psico'); }
  if (ps && !pi && meuEt(r, 'psico') && ps.avisou) poe('Questionário psicossocial: o cliente informou que todos responderam. Conferir e confirmar o recebimento', 's-ab', 'Desde ' + fmtD(ps.avisou).slice(0, 5), 'psico');
  if (c && (isAdm() || perm().tar === 'psico' || meuEt(r, 'formcli') || meuEt(r, 'elab')) &&   // resposta do cliente: também para a secretária e os administradores
     c.status === 'Enviado' && vistoCli()[r.id] !== c.enviadoEm) poe('O cliente enviou o formulário preenchido', 's-ok', 'Recebido em ' + fmtD(diaLocal(c.enviadoEm)).slice(0, 5), 'formcli');
  S.registros.filter(p => p.modulo === 'pendencia' && !p.excluido && p.dados.tarefa === r.id && p.dados.status !== 'Concluída' && p.dados.resp === S.user.id && (perm().tar === 'psico' || p.criadoPorId !== S.user.id)).forEach(p => { const n = p.dados.prazo ? difDias(hoje(), p.dados.prazo) : null; poe('Pendência para você: ' + p.dados.texto, n === null ? 's-ab' : cor(n), n === null ? 'Aberta' : txtPrazo(n), p.dados.etapa); });
  if (a && a.falta <= AVISO_TAR && meuEt(r, a.k) && !out.some(x => x.k === a.k)) poe(a.nome, cor(a.falta), txtPrazo(a.falta), a.k);
  return out;
}
const edTar = () => perm().tar === true;   // a secretária ('psico') acompanha e dá o ok no questionário
let TARF = { st: 'Em andamento', q: 'todas' }, TARE = '';
function tarLista(emp) {
  if (!perm().tar) return toast('Atualize o servidor (Código.gs) para usar os processos.', 5000);
  if (emp !== undefined && typeof emp === 'string') TARE = emp;
  VIEW = tarLista; SUJO = false; if (TARE) modAt('tarefa'); else menu('check'); $('#empTopo').textContent = TARE ? nomeEmp(empresa(TARE)) : 'Processos';
  const todas = tarefas(TARE).filter(r => TARF.q === 'todas' || modTar(r.dados).etapas.some(e => meuEt(r, e.k))), and = todas.filter(r => r.dados.status === 'Em andamento');
  const atual = r => etapasTar(r).find(x => !x.fim), l = todas.filter(r => TARF.st === 'todas' || r.dados.status === TARF.st).sort((a, b) => ((atual(a) || {}).prazo || '9').localeCompare((atual(b) || {}).prazo || '9'));
  const n = f => and.filter(r => { const a = atual(r); return a && f(a); }).length;
  $('#view').innerHTML = (TARE ? topo('Processos') : '<div class="cab"><div><small>Acompanhamento por etapas</small><h1>Processos</h1></div>' + (gerProc() ? '<div class="cbtns"><button id="tMd">Tipos de processo</button><button class="pri" id="tN">+ Novo processo</button></div>' : '') + '</div>') + `
   <div class="cards"><div class="card"><b>${and.length}</b><span>Em andamento</span></div><div class="card ${n(a => a.falta < 0) ? 'alert' : ''}"><b>${n(a => a.falta < 0)}</b><span>Atrasados</span></div><div class="card"><b>${n(a => a.k === 'aprov' && a.x.enviada)}</b><span>Aguardando aprovação</span></div></div>
   <div class="toolbar"><select id="tS" aria-label="Situação">${['Em andamento', 'Concluída', 'Cancelada', 'todas'].map(x => `<option value="${x}" ${TARF.st === x ? 'selected' : ''}>${stProc(x)}</option>`).join('')}</select><select id="tQ" aria-label="Quem">${[['todas', 'De toda a equipe'], ['minhas', 'Com etapa minha']].map(([v, t]) => `<option value="${v}" ${TARF.q === v ? 'selected' : ''}>${t}</option>`).join('')}</select>${TARE && gerProc() ? '<button class="pri" id="tN">+ Novo processo</button>' : ''}</div>
   ${l.length ? l.map(r => { const et = etapasTar(r), a = et.find(x => !x.fim), d = r.dados; return `<button class="tile solto" data-t="${esc(r.id)}"><div class="ic"><em class="i i-doc"></em></div><div><b>${esc(modTar(d).nome)} · ${esc(nomeEmp(empresa(r.empresa)))}</b><span>${d.status !== 'Em andamento' ? esc(stProc(d.status)) : a ? 'Etapa ' + (et.indexOf(a) + 1) + ' de ' + et.length + ': ' + esc(a.nome) : ''}${a && d.status === 'Em andamento' ? ' · com ' + esc(nomeEt(r, a.k)) : ''}${d.status === 'Em andamento' && d.psi && !(d.etapas.psico || {}).fim ? ' · questionário: ' + txtPsi(r) : ''}${r._pendente ? ' · aguardando envio' : ''}</span>
      <div class="cbar">${et.map(x => `<i class="${x.fim ? 'ok' : x === a ? (x.falta < 0 ? 'atr' : 'and') : ''}"></i>`).join('')}</div></div>${d.status === 'Em andamento' && a ? `<span class="tag ${a.falta < 0 ? 's-nc' : a.falta <= AVISO_TAR ? 's-ab' : 's-na'}">${txtPrazo(a.falta)}</span>` : ''}${SETA}</button>`; }).join('') : '<div class="empty">Nenhum processo neste filtro.</div>'}`;
  if (TARE) ligaVolta();
  $('#tS').onchange = e => { TARF.st = e.target.value; tarLista(); }; $('#tQ').onchange = e => { TARF.q = e.target.value; tarLista(); };
  if ($('#tMd')) $('#tMd').onclick = tiposProc; if ($('#tN')) $('#tN').onclick = () => tarNova(TARE); $$('[data-t]').forEach(b => b.onclick = () => tarVer(b.dataset.t)); window.scrollTo(0, 0);
}
const novoToken = () => { const a = new Uint8Array(48), c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; crypto.getRandomValues(a); return Array.from(a, x => c[x % c.length]).join(''); };
function tarNova(emp) {
  const ms = [['', pgrAtual().nome]].concat(modelosProc().map(x => [x.id, x.dados.nome])); let e = emp || '', m = pgrAtual(), md = null;
  dialogo(`<h3 style="margin-top:0">Novo processo</h3><div class="in2"><div class="f"><label for="tM">Tipo de processo</label><select id="tM">${ms.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></div><div class="f"><label>Empresa *</label><div id="tEc"></div><input id="tEq" placeholder="Buscar empresa…" autocomplete="off"><div id="tEr"></div></div>
    <div class="f"><label>Início</label><input type="date" id="tI" value="${hoje()}"></div><div class="f" id="tEs"></div></div>
   <div class="dlgbar"><button id="tF">Cancelar</button><button class="pri" id="tO">Criar processo</button></div>`, fim => {
    const chip = () => { $('#tEc').innerHTML = e ? `<span class="chip">${esc(nomeEmp(empresa(e)))}</span>` : ''; }; chip(); buscaEmpresa('#tEq', '#tEr', id => { e = id; chip(); });
    const dias = () => m.etapas.map((_, i) => $('#tD' + i).value.trim()), ve = () => { let b = $('#tI').value; dias().forEach((n, i) => { b = b && /^\d{1,3}$/.test(n) ? addDias(b, +n) : ''; $('#tP' + i).textContent = b ? 'até ' + fmtD(b).slice(0, 5) : ''; }); };
    const mostra = () => {
      $('#tEs').innerHTML = `<label>Responsável e prazo de cada etapa, em dias depois da anterior</label>${m.etapas.map((x, i) => `<div class="tdias resp"><span>${i + 1}. ${esc(x.nome)}</span><select id="tR${i}" aria-label="Responsável por: ${esc(x.nome)}">${opEt(x.k, md ? x.resp : x.resp || sugereEt(x.k))}</select><input id="tD${i}" inputmode="numeric" value="${x.dias}" aria-label="Dias para: ${esc(x.nome)}"><small id="tP${i}"></small></div>`).join('')}`;
      m.etapas.forEach((_, i) => $('#tD' + i).oninput = ve); ve(); };
    $('#tM').onchange = ev => { md = modelosProc().find(x => x.id === ev.target.value) || null; m = md ? md.dados : pgrAtual(); mostra(); }; mostra(); $('#tI').onchange = ve; $('#tF').onclick = () => fim();
    $('#tO').onclick = async () => {
      if (!e) return toast('Escolha a empresa.'); if (!$('#tI').value) return toast('Informe o início.'); if (dias().some(n => !/^[1-9]\d{0,2}$/.test(n))) return toast('Informe o prazo de cada etapa, em dias.');
      const resp = m.etapas.map((_, i) => $('#tR' + i).value); if (resp.some(x => !x)) return toast('Escolha o responsável de cada etapa.');
      if (!md && tarefas(e).some(r => r.dados.tipo === 'pgr' && r.dados.status === 'Em andamento')) return toast('Esta empresa já tem um PGR em andamento.', 5000);
      const et = {}; m.etapas.forEach((x, i) => { et[x.k] = { resp: resp[i], dias: +dias()[i], fim: '', por: '', obs: [], anexos: [] }; });
      const base = { tecnico: resp[0], inicio: $('#tI').value, status: 'Em andamento', etapas: et };
      const r = await salvarRegistro('tarefa', null, base.inicio, md ? Object.assign({ tipo: 'mod', modeloId: md.id, modelo: { nome: m.nome, etapas: m.etapas.map(x => ({ k: x.k, nome: x.nome })) } }, base) : Object.assign({ tipo: 'pgr', token: novoToken(), psicoLink: '' }, m.pgr ? { modelo: { nome: m.nome, etapas: m.etapas.map(x => ({ k: x.k, nome: x.nome })) } } : {}, base), e);
      fim(); toast('Processo criado'); tarVer(r.id);
    };
  });
}
/* ---------- tipos de processo (só o administrador) ---------- */
function tiposProc() {
  if (procVelho()) return toast('Para criar outros tipos de processo, atualize antes o servidor (Código.gs, versão 29).', 6000);
  VIEW = tiposProc; SUJO = false; menu('check'); $('#empTopo').textContent = 'Processos'; const l = modelosProc();
  $('#view').innerHTML = topo('Tipos de processo') + `<div class="toolbar"><div style="flex:1" class="hint">Cada tipo tem as próprias etapas, com prazo e responsável sugeridos.</div><button class="pri" id="mN">+ Novo tipo</button></div>
   <div style="overflow:auto"><table class="list"><thead><tr><th>Processo</th><th>Etapas</th></tr></thead><tbody><tr class="cl" data-md="${PGR_ID}"><td><b>${esc(pgrAtual().nome)}</b><br><span class="hint">PGR, com os check lists da visita, formulário do cliente e avaliação psicossocial</span></td><td>${pgrAtual().etapas.map(x => esc(x.nome)).join(' › ')}</td></tr>${l.map(x => `<tr class="cl" data-md="${esc(x.id)}"><td><b>${esc(x.dados.nome)}</b></td><td>${x.dados.etapas.map(y => esc(y.nome)).join(' › ')}</td></tr>`).join('')}</tbody></table></div>`;
  ligaVolta(() => tarLista()); $('#mN').onclick = () => tipoForm(); $$('[data-md]').forEach(t => t.onclick = () => tipoForm(t.dataset.md)); window.scrollTo(0, 0);
}
/* editor de etapas. id: um tipo de processo (PGR_ID é o PGR); proc: um processo já criado */
function tipoForm(id, proc) {
  const ePgr = id === PGR_ID || !!proc && proc.dados.tipo === 'pgr'; if ((ePgr || proc) && edVelho()) return;
  const r = id && !ePgr ? S.registros.find(x => x.id === id) : null, nk = () => 'e' + Math.random().toString(36).slice(2, 10), nova = () => ({ k: nk(), nome: '', dias: 7, resp: '' });
  const d = proc ? { nome: modTar(proc.dados).nome, inicio: proc.dados.inicio, etapas: modTar(proc.dados).etapas.map(x => { const e = proc.dados.etapas[x.k] || {}; return { k: x.k, nome: x.nome, dias: e.dias || x.dias || 7, resp: respEt(proc, x.k) }; }) } : ePgr ? JSON.parse(JSON.stringify(pgrAtual())) : r ? JSON.parse(JSON.stringify(r.dados)) : { k: 'modelo', nome: '', etapas: [nova(), nova()] };
  const volta = () => proc ? tarVer(proc.id) : tiposProc(), antes = proc ? JSON.parse(JSON.stringify(d)) : null, fixa = x => ePgr && PGR_FIXAS[x.k];
  /* no processo já criado, só sai a etapa que ainda não tem nada registrado */
  const usada = x => { if (!proc) return false; const e = proc.dados.etapas[x.k] || {}; return !!(e.fim || (e.obs || []).length || (e.anexos || []).length || (x.k === 'solic' && solProc(proc.id)) || S.registros.some(p => p.modulo === 'pendencia' && !p.excluido && p.dados.tarefa === proc.id && p.dados.etapa === x.k)); };
  VIEW = null; SUJO = false;
  $('#view').innerHTML = topo(proc ? 'Editar processo · ' + d.nome + ' · ' + nomeEmp(empresa(proc.empresa)) : ePgr ? 'Etapas do PGR' : r ? 'Tipo de processo' : 'Novo tipo de processo') + (proc ? `<div class="sec"><div class="in" style="padding-top:20px"><div class="f c8"><label for="mA">Nome do processo *</label><input id="mA" maxlength="80" value="${esc(d.nome)}"></div><div class="f c4"><label for="mI">Início do processo *</label><input type="date" id="mI" value="${esc(d.inicio)}"></div></div></div>` : `<div class="sec"><div class="in" style="padding-top:20px"><div class="f c12"><label for="mA">Nome do processo *</label><input id="mA" maxlength="80" value="${esc(d.nome)}" placeholder="Ex.: LTCAT, laudo de insalubridade, treinamento de brigada"></div></div></div>`) + `
   <div class="grp">Etapas, na ordem em que acontecem</div><div id="mE"></div><button type="button" id="mM">+ Adicionar etapa</button>
   <p class="hint" style="margin-top:14px">${proc ? 'A mudança vale só para este processo. O prazo de cada etapa conta a partir do fim da anterior.' : `O prazo e o responsável são sugestões: você confirma ou troca ao criar cada processo.${r || ePgr ? ' Mudar aqui não altera os processos já criados.' : ''}`}</p>
   <div class="formbar">${r && isAdm() ? '<button class="dan" id="mX">Excluir tipo</button>' : ''}${ePgr && !proc ? '<button id="mP">Voltar às etapas padrão</button>' : ''}<div style="flex:1"></div><button id="mV">Voltar</button><button class="pri" id="mS">Salvar</button></div>`;
  const pode = (i, v) => { const a = d.etapas[i], b = d.etapas[i + v]; return !!b && !(ePgr && (a.k === 'aprov' || b.k === 'aprov')); };
  const mostra = () => {
    $('#mE').innerHTML = d.etapas.map((x, i) => `<div class="qcard"><div class="ocab"><b>Etapa ${i + 1}</b><div class="cbtns" style="margin:0"><button type="button" class="sm" data-mv="${i}.-1" aria-label="Subir a etapa ${i + 1}" ${pode(i, -1) ? '' : 'disabled'}>Subir</button><button type="button" class="sm" data-mv="${i}.1" aria-label="Descer a etapa ${i + 1}" ${pode(i, 1) ? '' : 'disabled'}>Descer</button>${fixa(x) || usada(x) ? '' : `<button type="button" class="sm dan" data-mr="${i}" ${d.etapas.length > 1 ? '' : 'disabled'}>Remover</button>`}</div></div>
     ${fixa(x) ? `<p class="hint" style="margin:-6px 0 10px">Etapa do portal, ${PGR_FIXAS[x.k]}. Não pode ser removida.</p>` : usada(x) ? '<p class="hint" style="margin:-6px 0 10px">Já tem registros. Não pode ser removida.</p>' : ''}<div class="f" style="margin:0 0 12px"><label>O que é feito nesta etapa *</label><input data-m="${i}.nome" maxlength="120" value="${esc(x.nome)}"></div><div class="duo"><div class="f"><label>Responsável</label><select data-m="${i}.resp">${proc ? opEt(x.k, x.resp) : `<option value="">Escolher ao criar o processo</option>${quemEt(x.k).map(u => `<option value="${esc(u.id)}" ${u.id === x.resp ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}`}</select></div><div class="f"><label>Prazo, em dias *</label><input data-m="${i}.dias" inputmode="numeric" value="${esc(x.dias)}"></div></div></div>`).join('');
    $$('#mE [data-m]').forEach(el => el.oninput = el.onchange = () => { const [i, k] = el.dataset.m.split('.'); d.etapas[+i][k] = el.value; SUJO = true; });
    $$('#mE [data-mv]').forEach(b => b.onclick = () => { const [i, v] = b.dataset.mv.split('.').map(Number); if (!pode(i, v)) return; const t = d.etapas.splice(i, 1)[0]; d.etapas.splice(i + v, 0, t); SUJO = true; mostra(); });
    $$('#mE [data-mr]').forEach(b => b.onclick = async () => { const x = d.etapas[+b.dataset.mr]; if (x.nome.trim() && !(await confirma('Remover esta etapa?', 'Remover'))) return; d.etapas.splice(+b.dataset.mr, 1); SUJO = true; mostra(); });
    $('#mM').disabled = d.etapas.length >= 20;
  }; mostra();
  if ($('#mA')) $('#mA').oninput = e => { d.nome = e.target.value; SUJO = true; }; if ($('#mI')) $('#mI').onchange = e => { d.inicio = e.target.value; SUJO = true; };
  $('#mM').onclick = () => { const i = d.etapas.length - (ePgr ? 1 : 0); d.etapas.splice(i, 0, nova()); SUJO = true; mostra(); $(`#mE [data-m="${i}.nome"]`).focus(); };
  ligaVolta(volta); $('#mV').onclick = () => sairTela(volta);
  if ($('#mP')) $('#mP').onclick = async () => { if (!(await confirma('Trocar pelas etapas, prazos e nomes padrão do PGR? Só vale depois de salvar.', 'Trocar'))) return; d.etapas = JSON.parse(JSON.stringify(MODELOS_TAR.pgr.etapas)).map(x => Object.assign(x, { resp: '' })); d.nome = 'PGR'; $('#mA').value = 'PGR'; SUJO = true; mostra(); };
  $('#mS').onclick = async () => {
    const nome = d.nome.trim(); if (!nome) return toast('Informe o nome do processo.'); if (!proc && ((!ePgr && (norm(nome) === 'pgr' || mesmoNome(pgrAtual().nome, nome))) || modelosProc().some(x => x.id !== id && mesmoNome(x.dados.nome, nome)))) return toast('Já existe um tipo com este nome.');
    const f = d.etapas.findIndex(x => !x.nome.trim()); if (f >= 0) return toast(`Escreva o que é feito na etapa ${f + 1}.`); const g = d.etapas.findIndex(x => !/^[1-9]\d{0,2}$/.test(String(x.dias).trim())); if (g >= 0) return toast(`Informe o prazo da etapa ${g + 1}, em dias.`);
    if (proc) return salvaProc();
    await salvarRegistro('tarefa', ePgr ? PGR_ID : id || null, hoje(), Object.assign({ k: 'modelo', nome, etapas: d.etapas.map(x => ({ k: x.k, nome: x.nome.trim(), dias: +x.dias, resp: x.resp || '' })) }, ePgr ? { pgr: true } : {}), '*'); SUJO = false; toast(ePgr ? 'Etapas do PGR salvas' : 'Tipo de processo salvo'); tiposProc();
  };
  const salvaProc = async () => {
    if (!d.inicio) return toast('Informe o início do processo.'); const s = d.etapas.findIndex(x => !x.resp && !antes.etapas.some(y => y.k === x.k)); if (s >= 0) return toast(`Escolha o responsável da etapa ${s + 1}.`);
    const n = JSON.parse(JSON.stringify(S.registros.find(x => x.id === proc.id).dados)), et = {}, em = { por: S.user.nome, em: hoje() };
    d.etapas.forEach(x => { const e = et[x.k] = n.etapas[x.k] || { resp: '', dias: +x.dias, fim: '', por: '', obs: [], anexos: [] }, a = antes.etapas.find(y => y.k === x.k), nota = [];   // o que mudou fica escrito nas observações da etapa
      if (a) { if (a.nome !== x.nome.trim()) nota.push(`Nome alterado: antes era "${a.nome}".`); if (+a.dias !== +x.dias) nota.push(`Prazo alterado de ${a.dias} para ${+x.dias} dia(s).`); if (a.resp !== x.resp) nota.push(`Responsável alterado de ${nomeEt(proc, x.k)} para ${nomeUsr(x.resp)}.`); }
      e.dias = +x.dias; if (!a || a.resp !== x.resp) e.resp = x.resp; if (nota.length) e.obs = (e.obs || []).concat(Object.assign({ t: nota.join(' ') }, em)); if (x.k === 'visita' && x.resp) n.tecnico = x.resp; });
    n.etapas = et; n.inicio = d.inicio; n.modelo = { nome: d.nome.trim(), etapas: d.etapas.map(x => ({ k: x.k, nome: x.nome.trim() })) };
    await salvarRegistro('tarefa', proc.id, n.inicio, n); SUJO = false; toast('Processo alterado'); tarVer(proc.id);
  };
  if ($('#mX')) $('#mX').onclick = async () => { if (!(await confirma('Excluir este tipo? Os processos já criados continuam.', 'Excluir'))) return; await excluirRegistro(r); SUJO = false; toast('Tipo excluído'); tiposProc(); };
  window.scrollTo(0, 0);
}
const linkCli = t => new URL('formulario.html', location.href.split('#')[0].split('?')[0]).href + '#' + t;
let TABERTA = null;
function tarVer(id) {
  const r = S.registros.find(x => x.id === id && !x.excluido); if (!r) return tarLista('');
  if (S.empresaId !== r.empresa) { S.empresaId = r.empresa; kv.set('empresa', r.empresa); }
  VIEW = () => tarVer(id); SUJO = false; if (TARE) modAt('tarefa'); else menu('check'); $('#empTopo').textContent = nomeEmp(empresa(r.empresa));
  const d = r.dados, m = modTar(d), pgr = d.tipo === 'pgr', et = etapasTar(r), a = et.find(x => !x.fim), c = formCli(id), cps = camposPgr(id), on = d.status === 'Em andamento', adm = isAdm(), edt = edTar(), pe = k => podeEt(r, k), okPs = pgr && pe('psico'), ult = m.etapas[m.etapas.length - 1].k;
  const sl = pgr ? solProc(id) : null, slA = sl && stSol(sl) === 'Alocada', slV = slA ? alocSol(sl)[0] : null, ondeSl = slV ? (slV.modulo === 'servico' ? quandoServ(slV.dados) + ', com ' + equipeServ(slV.dados) : quando(slV) + ', com ' + nomeUsr(slV.dados.tecnico)) : '';
  const soLe = k => k === 'solic' && !adm && !(S.versaoServ >= 30);   // o servidor 29 ainda não grava o que os outros escrevem nesta etapa
  const pds = S.registros.filter(x => x.modulo === 'pendencia' && !x.excluido && x.dados.tarefa === id), final = et[et.length - 1], h = hoje();
  if (!TABERTA || TABERTA.id !== id) TABERTA = { id, k: a ? a.k : '' };
  const acoes = x => { const b = [];
    if (pgr && x.k === 'solic') { if (sl) b.push(`<button data-ac="solver">Ver solicitação</button>`); if (on && adm && !x.fim) b.push(sl ? '<button class="pri" data-ac="solaloc">Colocar no cronograma</button>' : '<button class="pri" data-ac="solic">Solicitar visita</button>'); if (on && adm) b.push(x.fim ? (x.pelo ? '' : '<button data-ac="desfaz" data-k="solic">Reabrir etapa</button>') : '<button data-ac="conclui" data-k="solic">Concluir sem solicitação</button>'); return b.join(''); }
    if (pgr && x.k === 'visita') b.push(`<button data-ac="campo">Check list de levantamento de riscos (${cps.length})</button><button data-ac="entrev">Check list de verificação de riscos psicossociais (${nEnt(id)} de ${PSI.R.length})</button>`);
    if (x.k === 'formcli') { if (on && !x.fim) b.push('<button data-ac="link">Link para o cliente</button>'); if (c && (c.funcoes.length || c.razao)) b.push('<button data-ac="resp">Ver respostas</button>'); if (on && (edt || pe('formcli') || pe('elab')) && x.pelo) b.push('<button data-ac="reabre">Reabrir para o cliente corrigir</button>'); }
    if (x.k === 'psico') { const pi = d.psi, pp = on && !x.x.fim && podePsi(r);
      if (!pi && pp) b.push('<button class="pri" data-ac="psabre">Abrir questionário</button>');
      if (pi && !pi.fim && on) b.push(`<button data-ac="pslink">Link e QR Code</button>`); if (pi && !pi.fim && pp) b.push('<button data-ac="psprazo">Alterar prazo</button><button class="pri" data-ac="psfecha">Encerrar questionário</button>');
      if (pi && pi.fim) b.push('<button data-ac="psres">Ver resultado</button>'); if (pi && pi.fim && pp) b.push('<button data-ac="psreabre">Reabrir questionário</button>');
      if (d.psicoLink && on && !x.fim) b.push('<button data-ac="psico">Alterar link antigo</button>'); }
    if (x.k === 'psico') { if (on && okPs && (x.x.fim || !d.psi)) b.push(`<button data-ac="okps">${x.x.fim ? 'Alterar data' : d.psicoLink || x.avisou ? 'Confirmar recebimento' : 'Concluir sem questionário'}</button>`); return b.join(''); }
    if (x.k === 'elab') { if (on && pe('elab')) b.push(`<button class="${x.fim ? '' : 'pri'}" data-ac="datas">${x.x.ini ? (x.fim ? 'Alterar datas' : 'Informar término') : 'Informar início'}</button>`); return b.join(''); }
    if (x.k === 'aprov') { if (on && (pe('elab') || pe('aprov')) && !x.fim && !x.x.enviada) b.push('<button class="pri" data-ac="envia">Enviar para aprovação</button>'); if (on && pe('aprov') && x.x.enviada) b.push('<button class="dan" data-ac="devolve">Devolver com observação</button><button class="pri" data-ac="aprova">Aprovar</button>'); }
    else if (on && pe(x.k)) b.push(x.fim ? (x.pelo ? '' : `<button data-ac="desfaz" data-k="${x.k}">Reabrir etapa</button>`) : `<button class="pri" data-ac="conclui" data-k="${x.k}">${x.k === ult ? 'Concluir etapa e encerrar' : 'Concluir etapa'}</button>`);
    return b.join(''); };
  const estado = x => x.fim ? `<span class="tag s-ok">Concluída em ${fmtD(x.fim).slice(0, 5)}</span>` : x.avisou ? '<span class="tag s-ab">Aguardando confirmação</span>' : x.k === 'aprov' && x.x.enviada ? `<span class="tag ${x.falta < 0 ? 's-nc' : 's-pe'}">Aguardando aprovação</span>` : !on ? '<span class="tag s-na">Não concluída</span>' : x === a || x.falta < 0 ? `<span class="tag ${x.falta < 0 ? 's-nc' : x.falta <= AVISO_TAR ? 's-ab' : 's-pe'}">${txtPrazo(x.falta)}</span>` : '<span class="tag s-na">A fazer</span>';
  $('#view').innerHTML = `<div class="ttl"><button id="bVolta"><em class="i i-volta"></em> Voltar</button><h2>${esc(m.nome)} · ${esc(nomeEmp(empresa(r.empresa)))}</h2>${d.status !== 'Em andamento' ? `<span class="tag ${d.status === 'Concluída' ? 's-ok' : 's-na'}">${stProc(d.status)}</span>` : ''}</div>
   <p class="hint" style="margin-top:-8px">Início em ${fmtD(d.inicio)} · ${on ? `há ${Math.max(0, difDias(d.inicio, h))} dia(s) em andamento · previsão de término: ${fmtD(final.fim || final.prazo)}` : final.fim ? `concluído em ${difDias(d.inicio, final.fim)} dia(s)` : ''}</p>
   ${et.map((x, i) => `<details class="sec cet" data-ek="${x.k}" ${TABERTA.k === x.k ? 'open' : ''}><summary><span class="cnum ${x.fim ? 'ok' : x === a ? (x.falta < 0 ? 'atr' : 'and') : ''}">${x.fim ? '✓' : i + 1}</span><b>${esc(x.nome)}</b>${estado(x)}</summary><div class="tcorpo">
     <p class="hint" style="margin-bottom:2px">Responsável: <b>${esc(nomeEt(r, x.k))}</b>${on && gerProc() && !x.fim ? ` · <a href="#" data-rs="${x.k}">trocar</a>` : ''}</p><p class="hint">Prazo: <b>${x.x.dias} dia(s)</b>, até ${fmtD(x.prazo)}${x.fim ? ` · levou ${Math.max(0, difDias(x.ini, x.fim))} dia(s)${x.pelo === 'cliente' ? ', concluída pelo cliente no link' : x.pelo === 'psi' ? ', ao encerrar o questionário' : x.pelo === 'visita' ? ', ao confirmar a visita no cronograma' : x.pelo ? ', ao entrar no cronograma' : x.x.por ? ', por ' + esc(x.x.por) : ''}` : ''}${on && (edt || gerProc()) && !soLe(x.k) && !x.fim ? ` · <a href="#" data-pz="${x.k}">alterar prazo</a>` : ''}</p>
     ${pgr && x.k === 'solic' && sl ? `<p class="hint">${slA ? `No cronograma: <b>${esc(ondeSl)}</b>` : `Solicitada para <b>${fmtD(sl.dados.data)} às ${esc(sl.dados.hora)}</b>. Falta colocar no cronograma.`}</p>` : ''}${pgr && x.k === 'visita' && slA && !x.fim ? `<p class="hint">Visita marcada: <b>${esc(ondeSl)}</b></p>` : ''}${pgr && x.k === 'visita' ? faltaVis(r, et).map(f => `<p class="hint"><b class="late">${f}.</b></p>`).join('') : ''}${x.k === 'formcli' && c && !x.fim ? `<p class="hint">O cliente já começou: ${c.funcoes.length} função(ões) no rascunho, última alteração em ${new Date(c.reg.atualizado).toLocaleString('pt-BR')}.</p>` : ''}${x.k === 'psico' && d.psi ? `<p class="hint"><b>${txtPsi(r)}</b> · ${d.psi.fim ? `encerrado por ${esc(d.psi.fimPor)} em ${fmtD(d.psi.fim)}` : `aberto em ${fmtD(d.psi.ini)} · prazo até ${fmtD(d.psi.prazo)}${d.psi.prazo < h ? ', <b class="late">prazo terminado</b>' : ''}`}</p>` : ''}${x.k === 'psico' && !x.fim ? `<p class="hint">${x.avisou ? `<b>O cliente informou em ${fmtD(x.avisou)} que todos responderam.</b> ` : ''}${!podePsi(r) ? 'Quem abre e encerra o questionário é ' + esc(nomeEt(r, 'psico')) + ', a secretária ou o administrador.' : !d.psi ? 'Abra o questionário para receber as respostas dos funcionários.' : 'Quando o número de respostas for suficiente, encerre o questionário. Ninguém mais responde, e a etapa é concluída.'}</p>` : ''}${x.k === 'elab' && x.x.ini ? `<p class="hint">Início da elaboração: <b>${fmtD(x.x.ini)}</b>${x.fim ? ` · término: <b>${fmtD(x.fim)}</b>` : ` · há ${Math.max(0, difDias(x.x.ini, h))} dia(s)`}</p>` : ''}${x.k === 'psico' && d.psicoLink ? `<p class="hint">Questionário: <a href="${esc(d.psicoLink)}" target="_blank" rel="noopener noreferrer">${esc(d.psicoLink)}</a></p>` : ''}${x.k === 'aprov' && x.x.enviada && !x.fim ? `<p class="hint">Enviado por ${esc(x.x.enviadaPor)} em ${fmtD(x.x.enviada)}. Os documentos estão nos anexos da etapa de elaboração.</p>` : ''}
     <div class="cbtns">${acoes(x)}</div>
     <div class="tcol"><div><h3>Observações</h3>${(x.x.obs || []).map(o => `<div class="tob"><div>${esc(o.t).replace(/\n/g, '<br>')}</div><span>${esc(o.por)} · ${fmtD(o.em)}</span></div>`).join('') || '<p class="hint">Nenhuma.</p>'}${on && !soLe(x.k) ? `<button class="sm" data-ob="${x.k}">+ Observação</button>` : ''}</div>
      <div><h3>Anexos</h3>${(x.x.anexos || []).map((f, j) => `<div class="tax"><button class="lnk" data-bx="${esc(f.chave)}" data-nm="${esc(f.nome)}"><em class="i i-doc"></em> ${esc(f.nome)}</button><span>${esc(f.por)} · ${fmtD(f.em)}</span>${on && edt ? `<button class="lnk dan" data-rx="${x.k}.${j}" aria-label="Retirar anexo">✕</button>` : ''}</div>`).join('') || '<p class="hint">Nenhum.</p>'}${on && !soLe(x.k) ? `<label class="btn sm"><em class="i i-clipe"></em> Anexar arquivo<input type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png" data-ax="${x.k}" hidden></label>` : ''}</div>
      <div><h3>Pendências</h3>${pds.filter(p => p.dados.etapa === x.k).map(p => `<div class="tob"><button class="lnk" data-pp="${esc(p.id)}">${esc(p.dados.texto)}</button><span>${p.dados.status === 'Concluída' ? 'Concluída por ' + esc(p.dados.concluidaPor) : esc(p.dados.externo || nomeUsr(p.dados.resp)) + (p.dados.prazo ? ' · até ' + fmtD(p.dados.prazo).slice(0, 5) : '')}</span></div>`).join('') || '<p class="hint">Nenhuma.</p>'}${on ? `<button class="sm" data-np="${x.k}">+ Registrar pendência</button>` : ''}</div></div></div></details>`).join('')}
   <div class="toolbar">${d.status === 'Concluída' && pgr && edt ? '<button class="pri" id="tVal">Registrar a validade do PGR</button>' : ''}<div class="sp"></div>${gerProc() && on ? '<button id="tEd">Editar processo</button>' : ''}${adm ? (on ? '<button class="dan" id="tCan">Cancelar processo</button>' : '<button id="tRe">Reabrir processo</button>') + '<button class="dan" id="tDel">Excluir</button>' : ''}</div>`;
  ligaVolta(() => tarLista()); window.scrollTo(0, 0);
  const grava = async (muda, msg) => { const at = S.registros.find(x => x.id === id), n = JSON.parse(JSON.stringify(at.dados)); if (pgr && gerProc() && !n.etapas.solic && m.etapas.some(e => e.k === 'solic')) n.etapas.solic = { resp: '', dias: 2, fim: '', por: '', obs: [], anexos: [] }; muda(n); const y = window.scrollY; await salvarRegistro('tarefa', id, n.inicio, n); if (msg) toast(msg); tarVer(id); window.scrollTo(0, y); };
  const quem = () => ({ por: S.user.nome, em: hoje() });
  $$('details[data-ek]').forEach(x => x.addEventListener('toggle', () => { if (x.open) TABERTA.k = x.dataset.ek; }));
  const texto = (tit, rot, ok) => dialogo(`<h3 style="margin-top:0">${tit}</h3><div class="f"><label>${rot}</label><textarea id="xT" rows="4"></textarea></div><div class="dlgbar"><button id="xF">Cancelar</button><button class="pri" id="xO">Salvar</button></div>`, fim => { $('#xF').onclick = () => fim(); $('#xO').onclick = () => { const t = $('#xT').value.trim().slice(0, 2000); if (!t) return toast('Escreva o texto.'); fim(); ok(t); }; });
  $$('[data-ob]').forEach(b => b.onclick = () => texto('Observação', 'O que precisa ficar registrado nesta etapa?', t => grava(n => { (n.etapas[b.dataset.ob].obs = n.etapas[b.dataset.ob].obs || []).push(Object.assign({ t }, quem())); }, 'Observação registrada')));
  $$('[data-pz]').forEach(b => b.onclick = e => { e.preventDefault(); const k = b.dataset.pz, x = et.find(y => y.k === k);
    dialogo(`<h3 style="margin-top:0">Alterar prazo</h3><p>${esc(x.nome)}</p><div class="f"><label>Dias a partir de ${fmtD(x.ini)}</label><input id="xD" inputmode="numeric" value="${x.x.dias}"></div><div class="dlgbar"><button id="xF">Cancelar</button><button class="pri" id="xO">Salvar</button></div>`, fim => { $('#xF').onclick = () => fim(); $('#xO').onclick = () => { const v = $('#xD').value.trim(); if (!/^[1-9]\d{0,2}$/.test(v)) return toast('Informe os dias.'); fim(); grava(n => { n.etapas[k].obs = (n.etapas[k].obs || []).concat(Object.assign({ t: `Prazo alterado de ${x.x.dias} para ${v} dia(s).` }, quem())); n.etapas[k].dias = +v; }, 'Prazo alterado'); }; }); });
  $$('[data-rs]').forEach(b => b.onclick = e => { e.preventDefault(); const k = b.dataset.rs, x = et.find(y => y.k === k), q0 = respEt(r, k);
    dialogo(`<h3 style="margin-top:0">Responsável pela etapa</h3><p>${esc(x.nome)}</p><div class="f"><label for="xR">Quem fica com esta etapa e recebe os avisos</label><select id="xR">${opEt(k, q0)}</select></div><div class="dlgbar"><button id="xF">Cancelar</button><button class="pri" id="xO">Salvar</button></div>`, fim => { $('#xF').onclick = () => fim(); $('#xO').onclick = () => { const v = $('#xR').value; if (!v) return toast('Escolha o responsável.'); fim(); if (v === q0) return;
      grava(n => { n.etapas[k].obs = (n.etapas[k].obs || []).concat(Object.assign({ t: `Responsável alterado de ${nomeEt(r, k)} para ${nomeUsr(v)}.` }, quem())); n.etapas[k].resp = v; if (k === 'visita') n.tecnico = v; }, 'Responsável alterado'); }; }); });
  $$('[data-ax]').forEach(el => el.onchange = async () => { const f = el.files[0]; el.value = ''; if (!f) return;
    if (!navigator.onLine) return toast('Para anexar arquivos é preciso estar conectado.', 5000); if (f.size > 10e6) return toast('O arquivo precisa ter até 10 MB.', 5000); if (r._pendente) { await sincronizar(); await esperarSync(); }
    let a1; try { const b64 = await lerB64(f); a1 = await call('Enviando arquivo…', 'anexar', S.token, { tarefa: id, nome: f.name, b64 }); } catch (e) { return; }
    grava(n => { (n.etapas[el.dataset.ax].anexos = n.etapas[el.dataset.ax].anexos || []).push(Object.assign({ chave: a1.chave, nome: a1.nome }, quem())); }, 'Arquivo anexado'); });
  $$('[data-bx]').forEach(b => b.onclick = async () => { if (!navigator.onLine) return toast('Para abrir o arquivo é preciso estar conectado.'); let f; try { f = await call('Baixando…', 'baixarAnexo', S.token, b.dataset.bx); } catch (e) { return; }
    const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.b64), x => x.charCodeAt(0))], { type: f.mime })), l = document.createElement('a'); l.href = u; l.download = b.dataset.nm; l.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); });
  $$('[data-rx]').forEach(b => b.onclick = async () => { const [k, j] = b.dataset.rx.split('.'); if (await confirma('Retirar este anexo da etapa? O arquivo continua no Drive.', 'Retirar')) grava(n => { n.etapas[k].anexos.splice(+j, 1); }, 'Anexo retirado'); });
  const volta = () => tarVer(id);
  $$('[data-np]').forEach(b => b.onclick = () => pendForm(null, volta, { tarefa: id, etapa: b.dataset.np, texto: '' })); $$('[data-pp]').forEach(b => b.onclick = () => pendForm(S.registros.find(x => x.id === b.dataset.pp), volta));
  const psi = async (acao, o, msg) => { if (!navigator.onLine) return toast('Para isso é preciso estar conectado.', 5000); if (r._pendente) { await sincronizar(); await esperarSync(); } try { await call('Gravando…', 'psicoGerir', S.token, id, acao, o || {}); } catch (e) { return; } await sincronizar(); await esperarSync(); toast(msg); tarVer(id); };
  const psJan = (tit, acao, bot, msg) => { if (psiVelho()) return; const q = c ? c.funcoes.reduce((n, f) => n + (+f.qtd || 0), 0) : 0, p0 = d.psi || {}, pe0 = et.find(x => x.k === 'psico').prazo;
    dialogo(`<h3 style="margin-top:0">${tit}</h3><div class="duo"><div class="f"><label for="xP">Prazo para responder *</label><input type="date" id="xP" min="${h}" value="${esc(p0.prazo && p0.prazo >= h ? p0.prazo : pe0 > h ? pe0 : addDias(h, 7))}"></div><div class="f"><label for="xN">Quantos funcionários vão responder</label><input id="xN" inputmode="numeric" maxlength="4" value="${p0.total || q || ''}" placeholder="Opcional"></div></div><p class="hint">O número serve para acompanhar quantos faltam${q && !p0.total ? '. Este veio do formulário do cliente' : ''}. O questionário não fecha sozinho no fim do prazo: quem encerra é você.</p><div class="dlgbar"><button id="xF">Cancelar</button><button class="pri" id="xO">${bot}</button></div>`, fim => { $('#xF').onclick = () => fim(); $('#xO').onclick = () => { const prazo = $('#xP').value, n = $('#xN').value.trim(); if (!prazo || prazo < h) return toast('Informe o prazo, a partir de hoje.'); if (n && !/^\d{1,4}$/.test(n)) return toast('Informe só o número de funcionários.'); fim(); psi(acao, { prazo, total: +n || 0 }, msg); }; }); };
  const AC = {
    psabre: () => psJan('Abrir questionário', 'abrir', 'Abrir', 'Questionário aberto'), psprazo: () => psJan('Alterar prazo', 'alterar', 'Salvar', 'Prazo alterado'), psreabre: () => psJan('Reabrir questionário', 'reabrir', 'Reabrir', 'Questionário reaberto'),
    psfecha: async () => { if (psiVelho()) return; const n = nPsi(id); if (await confirma(`Até a última atualização, ${txtPsi(r)}. Encerrar? Ninguém mais consegue responder por este link, e a etapa é concluída.${nEnt(id) < PSI.R.length ? ' O check list de riscos psicossociais da visita ainda não está completo, mas pode ser feito depois.' : ''}${n < 5 && !(S.versaoServ >= 33) ? ' Com menos de 5 respostas, o resultado não aparece: atualize antes o servidor (Código.gs, versão 33).' : !n ? ' Sem nenhuma resposta, só a entrevista entra no relatório.' : ''}`, 'Encerrar')) psi('fechar', {}, 'Questionário encerrado e etapa concluída'); },
    pslink: () => psiLink(r), psres: () => psiRes(id), entrev: () => entrevForm(id),
    campo: () => campoLista(id), solic: () => solForm(null, r.empresa, 'Levantamento de PGR', id), solver: () => solDet(sl), solaloc: () => solAloca(sl), link: () => tarLink(r), resp: () => respCli(id),
    reabre: async () => { if (!navigator.onLine) return toast('É preciso estar conectado.'); if (!(await confirma('Reabrir o formulário para o cliente? Ele poderá alterar as respostas e terá de enviar de novo.', 'Reabrir'))) return; await salvarRegistro('pgrcliente', c.reg.id, c.reg.data, Object.assign({}, c.reg.dados, { status: 'Rascunho', enviadoEm: '' })); toast('Formulário reaberto. Avise o cliente.'); tarVer(id); },
    psico: () => dialogo(`<h3 style="margin-top:0">Questionário psicossocial</h3><div class="f"><label>Link do questionário</label><input id="xL" type="url" value="${esc(d.psicoLink)}" placeholder="https://"></div><p class="hint">O link aparece na página do cliente, com um botão para ele confirmar quando todos responderem.</p><div class="dlgbar"><button id="xF">Cancelar</button><button class="pri" id="xO">Salvar</button></div>`, fim => { $('#xF').onclick = () => fim(); $('#xO').onclick = () => { const v = $('#xL').value.trim(); if (v && !/^https:\/\/[^\s"'<>]{4,500}$/.test(v)) return toast('O link precisa começar com https://'); fim(); grava(n => { n.psicoLink = v; }, 'Link salvo'); }; }),
    okps: () => dialogo(`<h3 style="margin-top:0">Questionário psicossocial</h3><div class="f"><label>Data de conclusão</label><input type="date" id="xD" max="${h}" value="${esc(et.find(x => x.k === 'psico').fim || h)}"></div><p class="hint">Fica registrado que ${esc(S.user.nome)} confirmou o recebimento das respostas.${nEnt(id) < PSI.R.length ? ' <b>O check list de riscos psicossociais ainda não está completo.</b>' : ''}</p><div class="dlgbar">${et.find(x => x.k === 'psico').fim ? '<button class="dan" id="xR">Retirar a confirmação</button><div style="flex:1"></div>' : ''}<button id="xF">Cancelar</button><button class="pri" id="xO">Confirmar recebimento</button></div>`, fim => {
      const poe = (v, m) => { fim(); grava(n => { n.etapas.psico.fim = v; n.etapas.psico.por = v ? S.user.nome : ''; }, m); };
      $('#xF').onclick = () => fim(); if ($('#xR')) $('#xR').onclick = () => poe('', 'Confirmação retirada'); $('#xO').onclick = () => { const v = $('#xD').value; if (!v || v > hoje()) return toast('Informe a data de conclusão, até hoje.'); poe(v, 'Recebimento confirmado'); }; }),
    datas: () => { const x = et.find(y => y.k === 'elab'); dialogo(`<h3 style="margin-top:0">Elaboração do documento</h3><div class="duo"><div class="f"><label>Início *</label><input type="date" id="xI" max="${h}" value="${esc(x.x.ini || h)}"></div><div class="f"><label>Término</label><input type="date" id="xT" max="${h}" value="${esc(x.x.fim)}"></div></div><p class="hint">Deixe o término em branco enquanto estiver elaborando. Ao informar o término, a etapa é concluída.</p><div class="dlgbar"><button id="xF">Cancelar</button><button class="pri" id="xO">Salvar</button></div>`, fim => {
      $('#xF').onclick = () => fim(); $('#xO').onclick = async () => { const i = $('#xI').value, t = $('#xT').value; if (!i) return toast('Informe o início.'); if (i > hoje() || t > hoje()) return toast('A data não pode ser futura.'); if (t && t < i) return toast('O término não pode ser antes do início.'); fim();
        const f = t && !x.fim ? [!(x.x.anexos || []).length ? 'O documento não foi anexado.' : '', pds.some(p => p.dados.etapa === 'elab' && p.dados.status !== 'Concluída') ? 'Há pendência aberta nesta etapa.' : ''].filter(Boolean) : []; if (f.length && !(await confirma(f.join(' ') + ' Concluir assim mesmo?', 'Concluir'))) return;
        if (t && !x.fim) TABERTA.k = 'aprov'; grava(n => { n.etapas.elab.ini = i; n.etapas.elab.fim = t; n.etapas.elab.por = t ? S.user.nome : ''; }, t ? 'Etapa concluída' : 'Início registrado'); }; }); },
    conclui: async k => { const i = et.findIndex(x => x.k === k), ab = pds.filter(p => p.dados.etapa === k && p.dados.status !== 'Concluída').length; if ((ab || i > et.indexOf(a) || (pgr && k === 'visita' && (!cps.length || cps.some(x => faltaCampo(x.dados).length) || nEnt(id) < PSI.R.length))) && !(await confirma([ab ? `Há ${ab} pendência(s) aberta(s) nesta etapa.` : '', i > et.indexOf(a) ? 'Há etapa anterior não concluída.' : '', pgr && k === 'visita' ? [!cps.length ? 'O check list de levantamento de riscos está vazio.' : cps.some(x => faltaCampo(x.dados).length) ? 'Há ficha do check list de levantamento de riscos incompleta.' : '', nEnt(id) < PSI.R.length ? 'O check list de riscos psicossociais não está completo.' : ''].filter(Boolean).join(' ') : ''].filter(Boolean).join(' ') + ' Concluir assim mesmo?', 'Concluir'))) return;
      const enc = !pgr && k === ult; if (enc && !(await confirma('Esta é a última etapa. Concluir e encerrar o processo?', 'Encerrar'))) return;
      TABERTA.k = (et[i + 1] || {}).k; grava(n => { n.etapas[k].fim = hoje(); n.etapas[k].por = S.user.nome; if (enc) n.status = 'Concluída'; }, enc ? 'Processo concluído' : 'Etapa concluída'); },
    desfaz: async k => { if (await confirma('Reabrir esta etapa?', 'Reabrir')) grava(n => { n.etapas[k].fim = ''; n.etapas[k].por = ''; }, 'Etapa reaberta'); },
    envia: async () => { const f = et.filter(x => x.k !== 'aprov' && !x.fim); if (f.length && !(await confirma(`Falta concluir: ${f.map(x => x.nome.toLowerCase()).join(', ')}. Enviar para aprovação assim mesmo?`, 'Enviar'))) return; grava(n => { n.etapas.aprov.enviada = hoje(); n.etapas.aprov.enviadaPor = S.user.nome; }, 'Enviado para aprovação'); },
    devolve: () => texto('Devolver para correção', 'O que precisa ser corrigido?', t => { TABERTA.k = 'elab'; grava(n => { n.etapas.aprov.enviada = ''; n.etapas.elab.fim = ''; n.etapas.elab.obs = (n.etapas.elab.obs || []).concat(Object.assign({ t: 'Devolvido para correção: ' + t }, quem())); }, 'Devolvido para a elaboração'); }),
    aprova: async () => { if (await confirma('Aprovar o PGR e concluir o processo?', 'Aprovar')) grava(n => { n.etapas.aprov.fim = hoje(); n.etapas.aprov.por = S.user.nome; n.status = 'Concluída'; }, 'PGR aprovado'); } };
  $$('[data-ac]').forEach(b => b.onclick = () => AC[b.dataset.ac](b.dataset.k));
  if ($('#tVal')) $('#tVal').onclick = () => validadeForm((DOCS().find(x => /^PGR/.test(x.nome)) || { nome: 'PGR - Programa de Gerenciamento de Risco' }).nome);
  if ($('#tEd')) $('#tEd').onclick = () => tipoForm('', S.registros.find(x => x.id === id));
  if ($('#tCan')) $('#tCan').onclick = async () => { if (await confirma(pgr ? 'Cancelar este processo? O link do cliente para de funcionar.' : 'Cancelar este processo?', 'Cancelar processo')) grava(n => { n.status = 'Cancelada'; }, 'Processo cancelado'); };
  if ($('#tRe')) $('#tRe').onclick = async () => { if (await confirma('Reabrir o processo?', 'Reabrir')) grava(n => { n.status = 'Em andamento'; n.etapas[ult].fim = ''; if (pgr) n.etapas.aprov.enviada = ''; }, 'Processo reaberto'); };
  if ($('#tDel')) $('#tDel').onclick = async () => { if (!(await confirma(pgr ? 'Excluir o processo, os check lists da visita e as respostas do cliente?' : 'Excluir este processo?', 'Excluir'))) return; for (const x of cps.concat(partesCli(id), entrevPsi(id) || [], [r])) await excluirRegistro(x); toast('Processo excluído'); tarLista(); };
}
const lerB64 = f => new Promise((ok, no) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result).split(',')[1]); rd.onerror = () => { toast('Não foi possível ler o arquivo.'); no(Error('leitura')); }; rd.readAsDataURL(f); });
function tarLink(r) {
  const u = linkCli(r.dados.token), msg = `Olá! Para elaborar o PGR da ${nomeEmp(empresa(r.empresa))}, precisamos que a empresa preencha este formulário: ${u}`;
  dialogo(`<h3 style="margin-top:0">Link para o cliente</h3><p>O cliente abre pelo celular ou computador, sem senha. Pode salvar e continuar depois.</p><div class="f"><label>Link</label><input id="xU" readonly value="${esc(u)}"></div>
   ${r._pendente ? '<div class="aviso" style="margin-top:12px">Este processo ainda não foi enviado ao servidor. O link só funciona depois da sincronização.</div>' : ''}<p class="hint">Quem tiver este link consegue preencher o formulário. Envie só ao responsável na empresa.</p>
   <div class="dlgbar">${edTar() || podeEt(r, 'formcli') ? '<button id="xN">Gerar outro link</button>' : ''}<div style="flex:1"></div><button id="xF">Fechar</button><a class="btn" id="xW" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=${encodeURIComponent(msg)}">WhatsApp</a><button class="pri" id="xC">Copiar link</button></div>`, fim => {
    $('#xF').onclick = () => fim(); $('#xC').onclick = async () => { try { await navigator.clipboard.writeText(u); toast('Link copiado'); } catch (e) { $('#xU').select(); toast('Selecione e copie o link.'); } };
    if ($('#xN')) $('#xN').onclick = async () => { fim(); if (!(await confirma('Gerar outro link? O link anterior para de funcionar. O que o cliente já preencheu continua salvo.', 'Gerar'))) return; await salvarRegistro('tarefa', r.id, r.data, Object.assign({}, S.registros.find(x => x.id === r.id).dados, { token: novoToken() })); tarVer(r.id); tarLink(S.registros.find(x => x.id === r.id)); };
  });
}
/* ---------- avaliação psicossocial: link, entrevista e resultado ---------- */
const PSI = window.PSI;
const psiVelho = () => { if (S.versaoServ >= 31) return false; toast('Atualize antes o servidor (Código.gs, versão 31) para usar a avaliação psicossocial.', 6000); return true; };
const entrevPsi = id => S.registros.find(r => r.modulo === 'pgrentrev' && !r.excluido && r.dados.tarefa === id);
/* o que falta em um risco da entrevista: vazio quando está completo */
const faltaEnt = x => !x || !x.existe ? ['se o risco existe'] : x.existe === 'Não' ? [] : [!(x.semFonte || (x.fonte || []).length || x.fonteOutra) && 'fonte geradora', !(x.semMed || (x.med || []).length || x.medOutra) && 'medidas de controle', !x.expo && 'tempo de exposição'].filter(Boolean);
const nEnt = id => { const e = entrevPsi(id); return e ? PSI.R.filter(q => !faltaEnt((e.dados.riscos || {})[q.k]).length).length : 0; };
function qrImg(t) { const q = qrcode(0, 'M'); q.addData(t); q.make(); return q.createDataURL(8, 16); }
const libQr = () => window.qrcode ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'lib/qrcode.js'; s.onload = ok; s.onerror = () => no(Error('Não foi possível gerar o QR Code. Confira a internet.')); document.head.appendChild(s); });
async function psiLink(r) {
  const tk = r.dados.psi.token, u = new URL('psico.html', location.href.split('#')[0].split('?')[0]).href + '#' + tk, emp = nomeEmp(empresa(r.empresa)); let img = ''; try { await libQr(); img = qrImg(u); } catch (e) { toast(e.message, 5000); }
  const msg = `Olá! A ${emp} está fazendo a avaliação psicossocial. Responda pelo celular, sem se identificar, até ${fmtD(r.dados.psi.prazo)}: ${u}`;
  dialogo(`<h3 style="margin-top:0">Questionário para os funcionários</h3>${img ? `<img class="psqr" src="${img}" alt="QR Code do questionário">` : ''}<p>Cada funcionário aponta a câmera do celular e responde, sem senha e sem nome. Cada celular envia uma vez.</p><div class="f"><label>Link</label><input id="xU" readonly value="${esc(u)}"></div>
   <div class="enver"><b>Para responder no aparelho da Romseg</b><br>Ligue o modo coletivo no celular ou tablet que vai passar de mão em mão. Depois de cada envio, o questionário volta ao começo, em branco.<div class="cbtns" style="margin-top:10px"><button id="xM">Usar este aparelho no modo coletivo</button></div></div>
   <div class="dlgbar"><button id="xF">Fechar</button><div style="flex:1"></div>${img ? '<button id="xQ">Cartaz em PDF</button>' : ''}<a class="btn" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=${encodeURIComponent(msg)}">WhatsApp</a><button class="pri" id="xC">Copiar link</button></div>`, fim => {
    $('#xF').onclick = () => fim(); $('#xC').onclick = async () => { try { await navigator.clipboard.writeText(u); toast('Link copiado'); } catch (e) { $('#xU').select(); toast('Selecione e copie o link.'); } };
    $('#xM').onclick = async () => { fim(); if (!(await confirma('Abrir o questionário no modo coletivo neste aparelho? Para voltar ao portal, desligue o modo coletivo e abra o portal de novo. Fique por perto: o seu acesso ao portal continua aberto neste aparelho.', 'Ligar modo coletivo'))) return; try { localStorage.setItem('romseg_psicol_' + tk.slice(0, 12), String(Date.now())); } catch (e) { return toast('Este navegador não permite o modo coletivo.', 5000); } location.href = u; };
    if ($('#xQ')) $('#xQ').onclick = () => { fim(); pdfHtml(`<div class="cdoc" style="text-align:center">${CSS_DOC}${cabDoc()}<h1 style="font-size:24pt;margin:30px 0 10px">COMO ESTÁ O SEU TRABALHO?</h1><p style="text-align:center;font-size:14pt">Responda ao questionário de avaliação psicossocial.</p><img src="${img}" style="width:380px;height:380px;margin:18px auto;display:block"><p style="text-align:center;font-size:15pt"><b>Aponte a câmera do celular para o código.</b></p><p style="text-align:center;font-size:13pt">São ${PSI.Q.length} perguntas rápidas, até <b>${fmtD(r.dados.psi.prazo)}</b>.<br>Não pedimos nome, CPF nem matrícula. A empresa vê só o resultado somado do grupo.</p></div>`, 'Cartaz_questionario_psicossocial_' + emp.replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf'); };
  });
}

/* entrevista com a empresa: uma por processo. Cada passo fica guardado no aparelho e vai para o servidor ao sair */
function entrevForm(tid, passo) {
  if (psiVelho()) return;
  const t = S.registros.find(x => x.id === tid), r = entrevPsi(tid), pode = t.dados.status === 'Em andamento' && (edTar() || ['visita', 'psico', 'elab'].some(k => podeEt(t, k))) && (!r || podeEditar(r)), N = PSI.R.length;
  const d = r ? JSON.parse(JSON.stringify(r.dados)) : { tarefa: tid, avaliador: S.user.nome, data: hoje(), pessoas: [{ nome: '', cargo: '', setor: '' }], regime: [], contrato: [], riscos: {} }; let p = passo || 0;
  VIEW = null; SUJO = false; const volta = () => { sincronizar(); tarVer(tid); };
  const grava = async () => { if (!pode || !SUJO) return; await salvarRegistro('pgrentrev', 'ent-' + tid, d.data || hoje(), JSON.parse(JSON.stringify(d)), t.empresa, true); SUJO = false; };
  const op = (nome, l, sel, tipo) => l.map(v => { const [a, b] = Array.isArray(v) ? v : [v, v]; return `<label class="enck"><input type="${tipo}" name="e_${nome}" value="${esc(a)}" ${(tipo === 'radio' ? sel === a : (sel || []).includes(a)) ? 'checked' : ''}>${esc(b)}</label>`; }).join('');
  const liga = (nome, fn) => $$(`[name="e_${nome}"]`).forEach(el => el.onchange = () => { SUJO = true; fn($$(`[name="e_${nome}"]:checked`).map(x => x.value), el); });
  const mostra = () => {
    const q = p ? PSI.R[p - 1] : null, x = q ? d.riscos[q.k] = d.riscos[q.k] || {} : null, txt = (id, rot, v) => `<div class="f c12"><label for="${id}">${rot}</label><textarea id="${id}" rows="2" maxlength="600">${esc(v)}</textarea></div>`;
    $('#view').innerHTML = topo('Check list de verificação de riscos psicossociais') + `<div class="cbar" style="margin:0 0 14px">${PSI.R.map((y, i) => `<i class="${!faltaEnt(d.riscos[y.k]).length ? 'ok' : i === p - 1 ? 'and' : ''}"></i>`).join('')}</div>
     <div id="enF">${!q ? `<div class="sec"><h2>${esc(nomeEmp(empresa(t.empresa)))}</h2><div class="in"><div class="f c8"><label for="eA">Avaliador *</label><input id="eA" maxlength="120" value="${esc(d.avaliador)}"></div><div class="f c4"><label for="eD">Data da avaliação *</label><input type="date" id="eD" max="${hoje()}" value="${esc(d.data)}"></div>
       <div class="f c12"><label>Entrevistados *</label><div id="eP"></div>${pode ? '<button type="button" class="sm" id="eM">+ Adicionar entrevistado</button>' : ''}</div>
       <div class="f c6"><label>Regime de trabalho na empresa</label>${op('reg', PSI.REGIME, d.regime, 'checkbox')}</div><div class="f c6"><label>Tipos de contrato</label>${op('con', PSI.CONTRATO, d.contrato, 'checkbox')}</div></div></div>`
      : `<p class="hint" style="margin:0 0 6px">Risco ${p} de ${N} · ${esc(q.fator)}</p><div class="sec"><h2>${esc(q.nome)}</h2><div class="in"><div class="f c12"><div class="enver"><b>O que verificar</b><br>${q.ver.map(esc).join('<br>')}</div></div>
       <div class="f c12"><label>Este risco existe na empresa? *</label><div class="opts">${['Sim', 'Não'].map(v => `<label><input type="radio" name="e_ex" value="${v}" ${x.existe === v ? 'checked' : ''}>${v}</label>`).join('')}</div></div>
       ${x.existe !== 'Sim' ? '' : `<div class="f c6"><label>Fonte geradora *</label>${op('fo', q.fonte, x.fonte, 'checkbox')}<input id="eFo" maxlength="200" placeholder="Outra fonte" aria-label="Outra fonte geradora" value="${esc(x.fonteOutra)}"><label class="enck nh"><input type="checkbox" id="eFn" ${x.semFonte ? 'checked' : ''}>Nenhuma fonte geradora</label></div>
       <div class="f c6"><label>Medidas de controle que a empresa tem *</label>${op('me', q.med, x.med, 'checkbox')}<input id="eMo" maxlength="200" placeholder="Outra medida" aria-label="Outra medida de controle" value="${esc(x.medOutra)}"><label class="enck nh"><input type="checkbox" id="eMn" ${x.semMed ? 'checked' : ''}>Nenhuma medida de controle</label></div>
       <div class="f c12"><label>Tempo de exposição *</label>${op('expo', PSI.EXPO, x.expo, 'radio')}</div>`}${x.existe ? txt('eO', 'Observação', x.obs) : ''}</div></div>`}</div>
     <div class="formbar">${r && pode && !p ? '<button class="dan" id="eX">Excluir</button>' : ''}<button id="eV">${p ? 'Anterior' : 'Voltar'}</button><div style="flex:1"></div>${p < N ? `<button class="pri" id="eN">${p ? 'Próximo risco' : 'Ir para os riscos'}</button>` : '<button class="pri" id="eN">Concluir</button>'}</div>`;
    ligaVolta(async () => { await grava(); volta(); });
    const vai = async n => { await grava(); p = n; mostra(); window.scrollTo(0, 0); };
    if (!q) {
      const pess = () => { $('#eP').innerHTML = d.pessoas.map((y, i) => `<div class="enp">${[['nome', 'Nome'], ['cargo', 'Cargo'], ['setor', 'Setor']].map(([k, l]) => `<input data-pe="${i}.${k}" maxlength="120" placeholder="${l}" aria-label="${l} do entrevistado ${i + 1}" value="${esc(y[k])}">`).join('')}${d.pessoas.length > 1 && pode ? `<button type="button" class="sm dan" data-px="${i}">Remover</button>` : ''}</div>`).join('');
        $$('[data-pe]').forEach(el => el.oninput = () => { const [i, k] = el.dataset.pe.split('.'); d.pessoas[+i][k] = el.value; SUJO = true; }); $$('[data-px]').forEach(b => b.onclick = () => { d.pessoas.splice(+b.dataset.px, 1); SUJO = true; pess(); }); }; pess();
      $('#eA').oninput = e => { d.avaliador = e.target.value; SUJO = true; }; $('#eD').onchange = e => { d.data = e.target.value; SUJO = true; }; if ($('#eM')) $('#eM').onclick = () => { d.pessoas.push({ nome: '', cargo: '', setor: '' }); SUJO = true; pess(); };
      liga('reg', v => { d.regime = v; }); liga('con', v => { d.contrato = v; });
    } else {
      liga('ex', v => { x.existe = v[0]; const y = window.scrollY; mostra(); window.scrollTo(0, y); });
      /* "nenhuma" e as opções da lista não ficam marcadas ao mesmo tempo */
      const grupo = (nome, k, outra, sem, io, is) => { if (!$('#' + is)) return; liga(nome, v => { x[k] = v; if (v.length) { x[sem] = false; $('#' + is).checked = false; } });
        $('#' + io).oninput = e => { x[outra] = e.target.value; SUJO = true; if (e.target.value.trim()) { x[sem] = false; $('#' + is).checked = false; } };
        $('#' + is).onchange = e => { x[sem] = e.target.checked; SUJO = true; if (x[sem]) { x[k] = []; x[outra] = ''; $('#' + io).value = ''; $$(`[name="e_${nome}"]`).forEach(el => el.checked = false); } }; };
      grupo('fo', 'fonte', 'fonteOutra', 'semFonte', 'eFo', 'eFn'); grupo('me', 'med', 'medOutra', 'semMed', 'eMo', 'eMn'); liga('expo', v => { x.expo = v[0]; });
      if ($('#eO')) $('#eO').oninput = e => { x.obs = e.target.value; SUJO = true; };
    }
    if (!pode) $$('#enF input,#enF textarea').forEach(el => el.disabled = true);
    $('#eV').onclick = async () => { if (p) return vai(p - 1); await grava(); volta(); };
    $('#eN').onclick = async () => {
      if (pode && !q) { d.pessoas = d.pessoas.filter((y, i) => i === 0 || y.nome.trim() || y.cargo.trim() || y.setor.trim()); if (!d.avaliador.trim()) return toast('Informe o avaliador.'); if (!d.data) return toast('Informe a data da avaliação.'); if (!d.pessoas.some(y => y.nome.trim())) return toast('Informe pelo menos um entrevistado.'); }
      if (pode && q && x.existe) { const f = faltaEnt(x); if (f.length) return toast('Falta responder: ' + f.join(', ') + '.', 4500); }
      if (p < N) return vai(p + 1);
      await grava(); const f = PSI.R.findIndex(y => faltaEnt(d.riscos[y.k]).length); if (pode && f >= 0 && await confirma(`Falta responder ${PSI.R.filter(y => faltaEnt(d.riscos[y.k]).length).length} risco(s). Voltar ao primeiro que falta?`, 'Voltar ao risco')) return vai(f + 1);
      toast('Check list salvo'); volta(); };
    if ($('#eX')) $('#eX').onclick = async () => { if (!(await confirma('Excluir este check list?', 'Excluir'))) return; await excluirRegistro(entrevPsi(tid)); SUJO = false; toast('Check list excluído'); tarVer(tid); };
  };
  mostra(); window.scrollTo(0, 0);
}

/* ---------- resultado: índice de 0 a 100 por pergunta e por risco (0 é a melhor resposta possível) ---------- */
function psiCalc(c, qs) {   // c[pergunta] = [preferiu não responder, nunca, raramente, às vezes, frequentemente, sempre]
  const s = [0, 0, 0, 0, 0], ass = qs.every(q => q === 19 || q === 20);
  qs.forEach(q => { const v = c[q - 1].slice(1); (PSI.NEG.includes(q) ? v : v.reverse()).forEach((n, i) => { s[i] += n; }); });
  const n = s.reduce((a, b) => a + b, 0), pc = x => n ? x / n : 0;
  return { n, ass, relatos: ass ? n - s[0] : 0, fav: pc(ass ? s[0] : s[0] + s[1]), meio: pc(ass ? s[1] + s[2] : s[2]), desf: pc(s[3] + s[4]), ind: n ? Math.round(s.reduce((a, x, i) => a + x * i * 25, 0) / n) : 0 };
}
const psiNivel = x => !x || !x.n ? ['Sem resposta', '#7d8b86'] : x.ass ? (x.relatos ? ['Apurar', '#b3261e'] : ['Sem relato', '#1f8a5b']) : x.ind <= PSI.BAIXO ? ['Baixo', '#1f8a5b'] : x.ind <= PSI.MODERADO ? ['Moderado', '#b87a00'] : ['Alto', '#b3261e'];
const CSS_PSR = `<style>.psr h2{font:600 12.5pt Arial,sans-serif;color:#1f4d3a;margin:20px 0 8px}.psr table{font-size:9pt;margin:6px 0 12px}.psr th{text-transform:none;background:#e8f0ed}.psr th,.psr td{border:0;border-bottom:1px solid #d5dfdb;padding:5px 6px}.psr .n{text-align:right;width:46px}.psr td,.psr th,.psr li{line-height:1.3}.psr td{padding:4px 6px}.psr .g td{background:#f1f6f4;font-weight:700}
 .psr .ba{display:flex;height:11px;min-width:90px}.psr .ba i{display:block;height:11px}.psr .tg{display:inline-block;color:#fff;border-radius:3px;padding:2px 0;width:78px;text-align:center;font-weight:700;font-size:8pt}.psr ul{margin:4px 0 10px;padding-left:18px}.psr li{margin:3px 0}.psr .pp td{font-size:7.9pt;padding:2.5px 6px}.psr .iv td{vertical-align:top;font-size:8pt;padding:4px 5px 6px}.psr .iv ul{margin:0;padding-left:13px}.psr .no{font-size:8.2pt;color:#5d6b66;text-align:left}.psr .kp{display:flex;gap:10px}.psr .kp div{flex:1;border:1px solid #cddbd6;border-radius:5px;padding:8px 10px;font-size:9pt}.psr .kp b{display:block;font-size:15pt;color:#1f4d3a;line-height:1.3}.psr .lg i{display:inline-block;width:9px;height:9px;margin:0 5px 0 12px}</style>`;
function psiDoc(r, q) {   // q: resultado do servidor; sem respostas suficientes, sai só a entrevista
  const ent = (entrevPsi(r.id) || { dados: null }).dados, tem = q && q.c, pct = x => Math.round(x * 100) + '%', tag = x => { const [t, c] = psiNivel(x); return `<span class="tg" style="background:${c}">${t}</span>`; };
  const barra = x => `<div class="ba">${[[x.fav, '#1f8a5b'], [x.meio, '#e3b341'], [x.desf, '#b3261e']].map(([v, c]) => v ? `<i style="width:${v * 100}%;background:${c}"></i>` : '').join('')}</div>`, nums = x => `<td class="n">${pct(x.fav)}</td><td class="n">${pct(x.meio)}</td><td class="n">${pct(x.desf)}</td><td class="n"><b>${x.ass ? '–' : x.ind}</b></td>`;
  const R = PSI.R.map(y => ({ y, s: tem ? psiCalc(q.c, y.qs) : null, e: ent && ent.riscos ? ent.riscos[y.k] : null })), lg = '<p class="no lg"><i style="background:#1f8a5b;margin-left:0"></i>Resposta favorável<i style="background:#e3b341"></i>Às vezes<i style="background:#b3261e"></i>Resposta desfavorável</p>', cab = '<th>Respostas</th><th class="n">Fav.</th><th class="n">Às v.</th><th class="n">Desf.</th><th class="n">Índice</th>';
  let n = 0, h = `<div class="cdoc psr">${CSS_DOC}${CSS_PSR}${cabDoc()}<h1>RESULTADO DA AVALIAÇÃO PSICOSSOCIAL</h1>`; const sec = t => `<h2>${++n} – ${t}</h2>`;
  const li = l => l.length ? `<ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '—';
  if (ent) h += `<p class="no">Entrevista com a empresa em ${fmtD(ent.data)}, por ${esc(ent.avaliador)}. Entrevistados: ${ent.pessoas.filter(x => x.nome.trim()).map(x => esc([x.nome, x.cargo, x.setor].map(v => v.trim()).filter(Boolean).join(', '))).join('; ') || '—'}.${ent.regime.length ? ' Regime de trabalho: ' + esc(ent.regime.join(', ').toLowerCase()) + '.' : ''}${ent.contrato.length ? ' Contratos: ' + esc(ent.contrato.join(', ')) + '.' : ''}</p>`;
  if (tem) {
    const pi = r.dados.psi, peso = x => x.s.ass && x.s.relatos ? -1 : 0;
    h += `<div class="kp"><div><b>${q.n}${pi.total ? ' de ' + pi.total : ''}</b>pessoas responderam</div><div><b>${PSI.Q.length}</b>perguntas</div><div><b>${PSI.R.length}</b>riscos avaliados</div><div><b style="font-size:11pt;line-height:2">${fmtD(pi.ini).slice(0, 5)} a ${fmtD(pi.fim)}</b>período das respostas</div></div>`;
    h += sec('Riscos avaliados, do que mais precisa de atenção para o que menos precisa') + lg + `<table><thead><tr><th style="width:40%">Agente (risco)</th>${cab}<th style="width:90px">Risco</th></tr></thead><tbody>${R.slice().sort((a, b) => peso(a) - peso(b) || b.s.ind - a.s.ind).map(x => `<tr><td>${esc(x.y.nome)}</td><td>${barra(x.s)}</td>${nums(x.s)}<td>${tag(x.s)}</td></tr>`).join('')}</tbody></table>`;
    const it = PSI.Q.map((t, i) => ({ t, i: i + 1, s: psiCalc(q.c, [i + 1]) })), rel = it.filter(x => x.s.ass && x.s.relatos), at = it.filter(x => !x.s.ass && x.s.ind > PSI.BAIXO).sort((a, b) => b.s.ind - a.s.ind).slice(0, 6), div = R.filter(x => x.e && x.e.existe === 'Não' && (x.s.ass ? x.s.relatos : x.s.ind > PSI.BAIXO));
    h += `<div>${sec('Pontos de atenção')}${rel.length + at.length + div.length ? `<ul>${rel.map(x => `<li class="pq"><b>${esc(x.t)}</b> ${x.s.relatos} de ${x.s.n} ${x.s.relatos === 1 ? 'pessoa respondeu' : 'pessoas responderam'} diferente de "nunca". Precisa ser apurado.</li>`).join('')}${at.map(x => `<li class="pq"><b>${esc(x.t)}</b> ${pct(x.s.desf)} desfavorável, ${pct(x.s.meio)} às vezes. Índice ${x.s.ind}, risco ${psiNivel(x.s)[0].toLowerCase()}.</li>`).join('')}${div.map(x => `<li class="pq"><b>${esc(x.y.nome)}:</b> na entrevista, a empresa informou que este risco não existe, mas as respostas dos funcionários mostram sinais dele.</li>`).join('')}</ul>` : '<p>Nenhuma pergunta ficou acima do risco baixo.</p>'}</div>
     <p class="no pq">Índice de 0 a 100: 0 é a melhor resposta possível, 100 é a pior. Baixo: até ${PSI.BAIXO}. Moderado: até ${PSI.MODERADO}. Alto: acima de ${PSI.MODERADO}. Nas perguntas em que "sempre" é ruim, a conta é invertida. Violência e assédio não recebem nota: só "nunca" é favorável, "raramente" entra junto com "às vezes", e qualquer relato pede apuração.</p>`;
    h += `<div class="quebra"></div>${sec('Resultado por pergunta')}${lg}<table class="pp"><thead><tr><th style="width:59%">Pergunta</th>${cab}</tr></thead><tbody>${PSI.R.map(y => `<tr class="g"><td colspan="6">${esc(y.nome)}</td></tr>` + y.qs.map(k => { const s = psiCalc(q.c, [k]); return `<tr><td>${esc(PSI.Q[k - 1])}</td><td>${barra(s)}</td>${nums(s)}</tr>`; }).join('')).join('')}</tbody></table>`;
    const porF = q.funcoes.filter(f => f.nome !== 'Função não informada');   // o questionário não pergunta mais a função; respostas antigas ainda podem ter
    for (let i = 0; i < porF.length; i += 5) { const fs = porF.slice(i, i + 5); h += `<div class="pq">${i ? '' : sec('Índice por função')}<table><thead><tr><th style="width:38%">Agente (risco)</th>${fs.map(f => `<th style="text-align:center">${esc(f.nome)}<br>(${f.n})</th>`).join('')}</tr></thead><tbody>${PSI.R.map(y => `<tr><td>${esc(y.nome)}</td>${fs.map(f => { const s = psiCalc(f.c, y.qs), v = psiNivel(s); return `<td style="text-align:center;color:${v[1]}"><b>${s.ass || !s.n ? v[0] : s.ind}</b></td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`; }
    if (porF.length) h += '<p class="no">Só aparecem funções com pelo menos 5 respostas. As outras ficam somadas em "Demais funções", para ninguém ser identificado.</p>';
  } else if (q) h += `<p>${q.n ? `O questionário teve ${q.n} ${q.n === 1 ? 'resposta' : 'respostas'}. Com menos de ${q.min}, o resultado não é apresentado.` : 'O questionário não teve respostas.'} A avaliação se baseia na entrevista com a empresa.</p>`;
  if (ent) h += `<div class="quebra"></div>${sec('Inventário dos riscos psicossociais')}<table class="iv"><thead><tr><th style="width:21%">Agente (risco)</th><th style="width:22%">Fonte geradora</th><th style="width:18%">Possíveis danos</th><th style="width:24%">Medidas de controle existentes</th><th style="width:15%">Avaliação</th></tr></thead><tbody>${R.map(({ y, s, e }) => { e = e || {}; const sim = e.existe === 'Sim';
    return `<tr><td><b>${esc(y.nome)}</b></td><td>${sim ? (e.semFonte ? 'Nenhuma identificada' : li((e.fonte || []).concat(e.fonteOutra || []).filter(v => v.trim()))) : '—'}</td><td>${sim || (s && psiNivel(s)[0] !== 'Baixo') ? esc(y.dano) : '—'}</td><td>${sim ? (e.semMed ? '<b>Nenhuma medida</b>' : li((e.med || []).concat(e.medOutra || []).filter(v => v.trim()))) : '—'}</td><td>${s ? tag(s) + (s.ass || !s.n ? '' : `<br>Índice ${s.ind}`) + '<br>' : ''}Entrevista: ${!e.existe ? 'não avaliado' : sim ? 'existe' : 'não existe'}${sim && e.expo ? '<br>Exposição ' + e.expo.toLowerCase() : ''}${e.obs && e.obs.trim() ? `<br><i>${esc(e.obs.trim())}</i>` : ''}</td></tr>`; }).join('')}</tbody></table><p class="no">As condições do ambiente (ruído, calor, iluminação, produtos químicos e outros) são avaliadas no inventário geral do PGR.</p>`;
  return h + '</div>';
}
async function psiRes(id) {
  if (psiVelho()) return; if (!navigator.onLine) return toast('Para ver o resultado é preciso estar conectado.', 5000);
  const r = S.registros.find(x => x.id === id); let q; try { q = await call('Calculando…', 'psicoResultado', S.token, id); } catch (e) { return; } VIEW = null; const html = psiDoc(r, q), ent = entrevPsi(id);
  $('#view').innerHTML = topo('Resultado da avaliação psicossocial') + `${nEnt(id) < PSI.R.length ? `<div class="aviso" style="margin-bottom:12px">${ent ? 'O check list de riscos psicossociais da visita ainda não está completo' : 'O check list de riscos psicossociais da visita ainda não foi preenchido'}. O inventário dos riscos depende dele.</div>` : ''}${q.c && q.n < 5 ? `<div class="aviso" style="margin-bottom:12px"><b>${q.n === 1 ? 'Só 1 pessoa respondeu.' : `Só ${q.n} pessoas responderam.`}</b> Com tão poucas respostas, a empresa pode descobrir quem respondeu. Leia antes de entregar o PDF, principalmente se houver relato de assédio.</div>` : ''}<div class="toolbar"><button class="pri" id="pP"><em class="i i-doc"></em> Gerar PDF</button></div><div class="psrol">${html}</div>
   ${(q.coment || []).length ? `<div class="sec" style="margin-top:18px"><h2>Comentários dos funcionários</h2><div style="padding:6px 20px 20px"><p class="hint">Só a Romseg vê. Não saem no PDF, porque um comentário pode revelar quem escreveu.</p>${q.coment.map(x => `<div class="tob"><div>${esc(x).replace(/\n/g, '<br>')}</div></div>`).join('')}</div></div>` : ''}`;
  ligaVolta(() => tarVer(id)); $('#pP').onclick = () => pdfHtml(html, 'Avaliacao_psicossocial_' + nomeEmp(empresa(r.empresa)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf'); window.scrollTo(0, 0);
}
/* copia uma tabela para colar no Word */
async function copiaTabela(html) {
  try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([html.replace(/<\/(td|th)>/g, '\t').replace(/<\/tr>/g, '\n').replace(/<[^>]+>/g, '')], { type: 'text/plain' }) })]); toast('Copiado. Cole no Word com Ctrl + V.', 4000); }
  catch (e) { toast('O navegador não permitiu copiar.'); }
}
const CAMPOS_CLI = [['razao', 'Nome empresarial'], ['cnpj', 'CNPJ'], ['endereco', 'Endereço'], ['cep', 'CEP'], ['telefone', 'Telefone'], ['email', 'E-mail'], ['cidade', 'Cidade'], ['uf', 'Estado'], ['responsavel', 'Responsável pela empresa'], ['cpf', 'CPF'], ['cargo', 'Cargo']];
function respCli(id) {
  const c = formCli(id), r = S.registros.find(x => x.id === id); if (!c) return tarVer(id); VIEW = null;
  if (c.status === 'Enviado') { vistoCli()[id] = c.enviadoEm; try { localStorage.setItem('romseg_formvisto', JSON.stringify(vistoCli())); } catch (e) { } }
  const t1 = `<table class="list" border="1"><tbody>${CAMPOS_CLI.map(([k, l]) => `<tr><td><b>${l}</b></td><td>${esc(c[k]) || '—'}</td></tr>`).join('')}</tbody></table>`;
  const t2 = `<table class="list" border="1"><thead><tr><th>Setor</th><th>Função</th><th>Quantidade</th><th>Descrição de atividades</th></tr></thead><tbody>${c.funcoes.map(f => `<tr><td>${esc(f.setor)}</td><td>${esc(f.funcao)}</td><td>${esc(f.qtd)}</td><td>${esc(f.desc).replace(/\n/g, '<br>')}</td></tr>`).join('')}</tbody></table>`;
  $('#view').innerHTML = topo('Respostas do cliente') + `<p class="hint" style="margin-top:-8px">${c.status === 'Enviado' ? 'Enviado em ' + new Date(c.enviadoEm).toLocaleString('pt-BR') : '<b>Rascunho:</b> o cliente ainda não enviou'}</p>
   <div class="toolbar"><button id="cP"><em class="i i-doc"></em> PDF</button><button id="cC1">Copiar identificação</button><button id="cC2">Copiar setores e funções</button>${c.logo ? '<button id="cL"><em class="i i-imagem"></em> Baixar logomarca</button>' : ''}</div>
   <div class="grp">Identificação da empresa</div>${t1}<div class="grp">Setores, funções e atividades · ${c.funcoes.length}</div><div style="overflow:auto">${t2}</div>`;
  ligaVolta(() => tarVer(id)); const limpa = t => t.replace(' class="list"', ' style="border-collapse:collapse"');
  $('#cC1').onclick = () => copiaTabela(limpa(t1)); $('#cC2').onclick = () => copiaTabela(limpa(t2));
  $('#cP').onclick = () => pdfHtml(`<div class="cdoc">${CSS_DOC}${cabDoc()}<h1>FORMULÁRIO PARA A ELABORAÇÃO DO PGR</h1><p><b>1 – Identificação da empresa</b></p>${limpa(t1)}<p><b>2 – Setores, funções e atividades</b></p>${limpa(t2)}</div>`, 'Formulario_para_elaboracao_do_PGR_' + nomeEmp(empresa(r.empresa)).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf');
  if ($('#cL')) $('#cL').onclick = async () => { let f; try { f = await call('Baixando…', 'baixarAnexo', S.token, c.logo); } catch (e) { return; } const l = document.createElement('a'); l.href = 'data:' + f.mime + ';base64,' + f.b64; l.download = 'Logomarca.' + (f.mime === 'image/png' ? 'png' : 'jpg'); l.click(); };
  window.scrollTo(0, 0);
}

/* ---------- check list de campo (um registro por setor e função) ---------- */
const MED_PGR = [['trei', 'Trei.'], ['pop', 'POP'], ['epis', 'EPIs'], ['pca', 'PCA'], ['epc', 'EPC'], ['insp', 'Inspeção / manutenção']];
const EXPO_PGR = [['Eventual', 'Eventual', 'até 30 min'], ['Intermitente', 'Intermitente', 'até 400 min'], ['Permanente', 'Permanente / contínua', 'acima de 400 min']];
const AG_PGR = [   // o técnico escreve os agentes encontrados na visita
  ['fisico', 'Físico', 'Agentes físicos'], ['quimico', 'Químico', 'Agentes químicos'], ['biologico', 'Biológico', 'Agentes biológicos'],
  ['ergonomico', 'Ergonômico', 'Agentes ergonômicos'], ['psicossocial', 'Psicossocial', 'Agentes psicossociais'], ['acidente', 'Acidente', 'Agentes de acidente']];
const nomeTipoAg = t => (AG_PGR.find(x => x[0] === t) || ['', '—'])[1];
const ordAg = d => AG_PGR.flatMap(t => d.riscos.filter(x => x.tipo === t[0])).concat(d.riscos.filter(x => !AG_PGR.some(t => t[0] === x.tipo)));
/* o que ainda falta responder na ficha */
const faltaCampo = d => AG_PGR.filter(t => !(d.nao || {})[t[0]] && !d.riscos.some(x => x.tipo === t[0])).map(t => t[2]).concat(d.riscos.filter(x => !x.expo || !x.medir).map(x => x.risco)).concat((d.assin || {}).chave ? [] : ['Assinatura do técnico']);
function campoLista(id) {
  const r = S.registros.find(x => x.id === id), l = camposPgr(id), fc = ((formCli(id) || {}).funcoes || []).filter(f => (f.setor || f.funcao) && !l.some(x => mesmoNome(x.dados.setor, f.setor) && mesmoNome(x.dados.funcao, f.funcao))), on = r.dados.status === 'Em andamento' && (edTar() || podeEt(r, 'visita')); VIEW = () => campoLista(id); SUJO = false;
  $('#view').innerHTML = topo('Check list de levantamento de riscos') + `<p class="hint" style="margin-top:-8px">Avaliação qualitativa dos agentes em campo, com a participação dos colaboradores. Uma ficha por setor e função.</p>
   <div class="toolbar">${l.length ? '<button id="fP"><em class="i i-doc"></em> Gerar PDF</button><button id="fC">Copiar para o Word</button>' : ''}<div class="sp"></div>${on ? '<button class="pri" id="fN">+ Setor / função</button>' : ''}</div>
   ${l.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Setor</th><th>Função</th><th class="hide-m">Quant.</th><th>Agentes</th><th>Situação</th></tr></thead><tbody>${l.map(x => { const n = faltaCampo(x.dados).length; return `<tr class="cl" data-id="${esc(x.id)}"><td><b>${esc(x.dados.setor)}</b>${x._pendente ? ' <em class="i i-relogio" title="Ainda não enviado"></em>' : ''}</td><td>${esc(x.dados.funcao)}</td><td class="hide-m">${esc(x.dados.quant)}</td><td>${x.dados.riscos.length}</td><td>${n ? `<span class="tag s-ab">Falta responder ${n}</span>` : '<span class="tag s-ok">Completa</span>'}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty">Nenhum setor registrado ainda.</div>'}
   ${fc.length ? `<div class="grp">Informados pelo cliente, ainda sem ficha · ${fc.length}</div><div style="overflow:auto"><table class="list"><thead><tr><th>Setor</th><th>Função</th><th>Quant.</th><th></th></tr></thead><tbody>${fc.map((f, i) => `<tr><td><b>${esc(f.setor)}</b></td><td>${esc(f.funcao)}</td><td>${esc(f.qtd)}</td><td style="text-align:right">${on ? `<button class="sm" data-fc="${i}">Preencher</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  $$('[data-fc]').forEach(b => b.onclick = () => { const f = fc[+b.dataset.fc]; campoForm(id, '', { setor: f.setor, funcao: f.funcao, quant: f.qtd }); });
  ligaVolta(() => tarVer(id)); if ($('#fN')) $('#fN').onclick = () => campoForm(id); $$('tr[data-id]').forEach(t => t.onclick = () => campoForm(id, t.dataset.id));
  if ($('#fP')) $('#fP').onclick = () => pdfCampo(r, l); if ($('#fC')) $('#fC').onclick = () => copiaTabela(l.map(x => tabCampo(x.dados)).join('<br>')); window.scrollTo(0, 0);
}
async function campoForm(tid, id, pre) {   // pre: setor e função que o cliente informou
  const r = id ? S.registros.find(x => x.id === id) : null, t = S.registros.find(x => x.id === tid), c = formCli(tid);
  const d = r ? JSON.parse(JSON.stringify(r.dados)) : Object.assign({ tarefa: tid, setor: '', funcao: '', quant: '', data: hoje(), caract: '', riscos: [], nao: {}, resp: '' }, pre), pode = (edTar() || podeEt(t, 'visita')) && t.dados.status === 'Em andamento' && (!r || podeEditar(r));
  const aMinha = !r || !r.criadoPorId || r.criadoPorId === S.user.id, ult = aMinha ? camposPgr(tid).filter(x => x.id !== id && (x.dados.assin || {}).chave && x.dados.assin.porId === S.user.id && x.dados.assin.em === hoje())[0] : null;
  d.nao = d.nao || {}; delete d.ass; d.riscos.forEach(x => { if (!x.tipo) x.tipo = 'outro'; }); const antes = JSON.stringify(d);
  const cadAss = () => ({ chave: '', _src: S.assSrc, por: S.user.nome, porId: S.user.id, em: hoje() }); if (pode && aMinha && S.user.assinatura && !S.assSrc) await carregaAssinatura();
  if (pode && aMinha && S.assSrc && !(d.assin || {}).chave) d.assin = cadAss();   // a assinatura cadastrada já aparece; fica guardada na ficha ao salvar
  const src = {}, chs = d.riscos.map(x => x.foto).concat((d.assin || {}).chave, ult ? ult.dados.assin.chave : '').filter(Boolean); if (chs.length) { busy(true, 'Abrindo…'); try { Object.assign(src, await obterMidias(chs)); } finally { busy(false); } }
  VIEW = null; SUJO = false; const fs = c ? c.funcoes : [], op = l => [...new Set(l.filter(Boolean))].map(x => `<option value="${esc(x)}">`).join('');
  const cp = (k, l, cls, ex = '') => `<div class="f ${cls}"><label for="f_${k}">${l}</label><input id="f_${k}" data-k="${k}" value="${esc(d[k])}" ${ex}></div>`;
  $('#view').innerHTML = topo(r ? d.setor + ' · ' + d.funcao : 'Novo setor / função') + `<div id="cfF"><datalist id="lS">${op(fs.map(x => x.setor).concat(camposPgr(tid).map(x => x.dados.setor)))}</datalist><datalist id="lF">${op(fs.map(x => x.funcao))}</datalist>
   <div class="sec"><h2>${esc(nomeEmp(empresa(t.empresa)))}</h2><div class="in">${cp('setor', 'Setor *', 'c6', 'list="lS" autocomplete="off"')}${cp('funcao', 'Função *', 'c6', 'list="lF" autocomplete="off"')}${cp('quant', 'Quantidade', 'c4', 'inputmode="numeric"')}${cp('data', 'Data', 'c4', 'type="date"')}${cp('resp', 'Acompanhado por', 'c4', 'placeholder="Opcional"')}
    <div class="f c12"><label for="f_caract">Caracterização física das instalações</label><textarea id="f_caract" data-k="caract" rows="3" placeholder="Piso, paredes, cobertura, ventilação, iluminação, pé-direito…">${esc(d.caract)}</textarea></div></div></div>
   <p class="hint">Escreva os agentes encontrados nesta função e toque em Adicionar. Cada agente abre as perguntas. Se não houver nenhum na categoria, marque "Nenhum identificado".</p><div id="cR"></div>
   <div class="sec"><h2>Assinatura do técnico</h2><div style="padding:10px 20px 20px" id="cA"></div></div>
   <div class="formbar">${r && pode ? '<button class="dan" id="cD">Excluir</button>' : ''}<div style="flex:1"></div><button id="cV">Voltar</button>${r ? '<button id="cP">Gerar PDF</button>' : ''}${pode ? '<button class="pri" id="cO">Salvar</button>' : ''}</div></div>`;
  const cartao = x => { const i = d.riscos.indexOf(x), im = x._src || src[x.foto]; return `<div class="qcard agc" data-ag="${i}"><div class="ocab"><b>${esc(x.risco)}</b>${pode ? `<button type="button" class="sm dan" data-rr="${i}">Remover</button>` : ''}</div><div class="ocor">
     <div class="ofoto">${im || x.foto ? `${im ? `<img src="${im}" alt="Foto: ${esc(x.risco)}">` : '<span class="hint">Foto indisponível sem internet</span>'}${pode ? `<button type="button" class="sm dan" data-rf="${i}">Remover foto</button>` : ''}` : pode ? `<label class="btn"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-ft="${i}" hidden></label><label class="btn"><em class="i i-imagem"></em> Galeria<input type="file" accept="image/*" data-ft="${i}" hidden></label><span class="hint">Opcional · 1 foto</span>` : '<span class="hint">Sem foto</span>'}</div>
     <div class="in"><div class="f c12"><label>Fonte geradora</label><input data-r="${i}.fonte" value="${esc(x.fonte)}"></div>
      <div class="f c12"><label>Medidas de controle existentes</label><div class="opts">${MED_PGR.map(([k, l]) => `<label><input type="checkbox" data-m="${i}.${k}" ${x.med[k] ? 'checked' : ''}>${l === 'Trei.' ? 'Treinamento' : l}</label>`).join('')}</div></div>
      <div class="f c12"><label>Outras medidas</label><input data-r="${i}.outros" value="${esc(x.outros)}"></div>
      ${x.tipo === 'quimico' ? `<div class="f c12" data-fds="${i}"><label>FDS do produto (opcional)</label>${(x.fds || []).length ? anexosVis({ anexos: x.fds }, pode) : pode ? '' : '<span class="hint">Nenhuma FDS anexada.</span>'}${pode ? `<div class="cbtns" style="margin-top:6px"><label class="btn sm"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-fa="${i}" hidden></label><label class="btn sm"><em class="i i-clipe"></em> Anexar imagem ou PDF<input type="file" accept="image/*,.pdf,application/pdf" multiple data-fa="${i}" hidden></label></div>` : ''}</div>` : ''}
      <div class="f c12"><label>Tempo de exposição</label><div class="opts">${EXPO_PGR.map(([v, l, q]) => `<label><input type="radio" name="ex${i}" data-r="${i}.expo" value="${v}" ${x.expo === v ? 'checked' : ''}>${l}: ${q}</label>`).join('')}</div></div>
      <div class="f c12"><label>Precisa de medição?</label><div class="opts">${['Sim', 'Não'].map(v => `<label><input type="radio" name="md${i}" data-r="${i}.medir" value="${v}" ${x.medir === v ? 'checked' : ''}>${v}</label>`).join('')}</div></div></div></div></div>`; };
  const pinta = () => { const y = window.scrollY, gs = d.riscos.some(x => x.tipo === 'outro') ? AG_PGR.concat([['outro', 'Outros', 'Outros agentes']]) : AG_PGR;
    $('#cR').innerHTML = gs.map(([k, , tit]) => { const meus = d.riscos.filter(x => x.tipo === k);
      return `<div class="sec agt" data-tp="${k}"><h2>${tit}</h2><div class="agi">${k === 'outro' ? '' : `<div class="agn">${pode ? `<input data-o="${k}" placeholder="Escreva o agente encontrado" aria-label="${tit}: escreva o agente" maxlength="80"><button type="button" class="sm" data-ob="${k}">Adicionar</button>` : ''}${meus.length ? '' : `<div class="opts"><label class="nen"><input type="checkbox" data-n="${k}" ${d.nao[k] ? 'checked' : ''}>Nenhum identificado</label></div>`}</div>`}${meus.map(cartao).join('')}</div></div>`; }).join('');
    const novo = (k, n) => { d.riscos.push({ tipo: k, risco: n, fonte: '', med: {}, outros: '', expo: '', medir: '', foto: '' }); d.nao[k] = false; SUJO = true; };
    const tira = async x => { if ((x.fonte || x.outros || x.expo || x.medir || x.foto || x._src || (x.fds || []).length || Object.values(x.med).some(Boolean)) && !(await confirma(`Remover "${x.risco}" e o que foi respondido?`, 'Remover'))) return pinta(); d.riscos.splice(d.riscos.indexOf(x), 1); SUJO = true; pinta(); };
    $$('#cR [data-n]').forEach(el => el.onchange = () => { d.nao[el.dataset.n] = el.checked; SUJO = true; });
    const outro = k => { const n = $(`#cR [data-o="${k}"]`).value.trim(); if (!n) return toast('Escreva o nome do agente.'); if (d.riscos.some(x => x.tipo === k && x.risco.toLowerCase() === n.toLowerCase())) return toast('Este agente já foi adicionado.'); novo(k, n); pinta(); const f = $(`#cR [data-r="${d.riscos.length - 1}.fonte"]`); if (f) f.focus(); };
    $$('#cR [data-ob]').forEach(b => b.onclick = () => outro(b.dataset.ob)); $$('#cR [data-o]').forEach(el => el.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); outro(el.dataset.o); } });
    $$('#cR [data-r]').forEach(el => el.oninput = el.onchange = () => { const [i, k] = el.dataset.r.split('.'); d.riscos[+i][k] = el.value; SUJO = true; }); $$('#cR [data-m]').forEach(el => el.onchange = () => { const [i, k] = el.dataset.m.split('.'); d.riscos[+i].med[k] = el.checked; SUJO = true; });
    $$('#cR [data-rr]').forEach(b => b.onclick = () => tira(d.riscos[+b.dataset.rr]));
    $$('#cR [data-ft]').forEach(el => el.onchange = async () => { const f = el.files[0], x = d.riscos[+el.dataset.ft]; el.value = ''; if (!f) return; busy(true, 'Preparando foto…'); try { x._src = 'data:image/jpeg;base64,' + await prepararFoto(f); x.foto = ''; SUJO = true; pinta(); } catch (e) { toast(e.message, 5000); } finally { busy(false); } });
    $$('#cR [data-rf]').forEach(b => b.onclick = () => { const x = d.riscos[+b.dataset.rf]; x.foto = ''; delete x._src; SUJO = true; pinta(); });
    // FDS (ficha com dados de segurança) do agente químico: fotos das páginas ou PDF. Entra na fila e sobe quando houver internet
    $$('#cR [data-fds]').forEach(cx => { const x = d.riscos[+cx.dataset.fds]; cx.querySelectorAll('[data-at]').forEach((b, j) => b.onclick = () => { x.fds.splice(j, 1); SUJO = true; pinta(); }); cx.querySelectorAll('[data-av=""]').forEach(b => { b.disabled = true; }); });
    $$('#cR [data-fa]').forEach(el => el.onchange = async () => { const arqs = [...el.files], x = d.riscos[+el.dataset.fa]; el.value = ''; x.fds = x.fds || [];
      for (const f of arqs) { if (x.fds.length >= 10) { toast('São até 10 arquivos por agente.', 4000); break; } const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
        if (pdf && f.size > 10e6) { toast(`${f.name}: o PDF precisa ter até 10 MB.`, 5000); continue; } busy(true, 'Preparando arquivo…');
        try { const b64 = pdf ? await lerB64(f) : await prepararFoto(f); if (pdf && !b64.startsWith('JVBER')) throw Error(`${f.name} não é um PDF válido.`); let n = 1; while (x.fds.some(a => a.nome === `FDS página ${n}.jpg`)) n++;
          x.fds.push({ chave: '', nome: pdf ? f.name.slice(0, 90) : `FDS página ${n}.jpg`, mime: pdf ? 'application/pdf' : 'image/jpeg', _b64: b64 }); SUJO = true; } catch (e) { toast(e.message || 'Não foi possível ler o arquivo.', 5000); } finally { busy(false); } }
      pinta(); });
    if (!pode) $$('#cfF input,#cfF select,#cfF textarea').forEach(x => x.disabled = true); window.scrollTo(0, y); };
  /* só o técnico que fez a ficha assina, com o dedo, no próprio celular */
  const assina = () => { const a = d.assin || {}, im = a._src || src[a.chave], box = $('#cA');
    if (a.chave || a._src) box.innerHTML = `${im ? `<img class="sigok" src="${im}" alt="Assinatura de ${esc(a.por)}">` : '<p class="hint">Assinatura guardada. A imagem aparece quando houver internet.</p>'}<p class="hint" style="margin:6px 0">${esc(a.por)} · ${a.chave ? fmtD(a.em) : 'assinatura cadastrada, fica guardada na ficha ao salvar'}</p>${pode && aMinha ? `<button type="button" class="sm" id="cAl">${a.chave ? 'Assinar de novo' : 'Assinar com o dedo'}</button>` : ''}`;
    else if (!pode || !aMinha) box.innerHTML = '<p class="hint">Ainda não assinada. Quem assina é o técnico que fez a ficha.</p>';
    else box.innerHTML = `<p class="hint" style="margin:0 0 8px">Assine com o dedo no quadro abaixo.${S.assSrc ? ' Se deixar em branco, a sua assinatura cadastrada entra ao salvar.' : ' Para não precisar desenhar, cadastre a sua em Mais › Minha assinatura.'}</p><canvas class="sig sigg" id="cAc" aria-label="Quadro para assinar"></canvas><div class="cbtns" style="margin-top:8px"><button type="button" class="sm" id="cAx">Limpar</button>${S.assSrc ? '<button type="button" class="sm" id="cAk">Usar a assinatura cadastrada</button>' : ult && src[ult.dados.assin.chave] ? '<button type="button" class="sm" id="cAu">Usar a minha assinatura de hoje</button>' : ''}</div><p class="hint" style="margin:8px 0 0">${esc(S.user.nome)}</p>`;
    if ($('#cAl')) $('#cAl').onclick = () => { d.assin = null; SUJO = true; assina(); };
    if ($('#cAk')) $('#cAk').onclick = () => { delete d._assina; d.assin = cadAss(); SUJO = true; assina(); };
    if ($('#cAu')) $('#cAu').onclick = () => { d.assin = { chave: ult.dados.assin.chave, por: S.user.nome, porId: S.user.id, em: hoje() }; SUJO = true; assina(); };
    const cv = $('#cAc'); if (!cv) return;
    const q = cv.getBoundingClientRect(); cv.width = q.width * 2; cv.height = q.height * 2; const cx = cv.getContext('2d'); cx.scale(2, 2); cx.lineWidth = 2.2; cx.lineCap = cx.lineJoin = 'round'; cx.strokeStyle = '#0b2a4a';
    let on = false, tam = 0, ant = null; const p = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    cv.onpointerdown = e => { on = true; cv.setPointerCapture(e.pointerId); ant = p(e); cx.beginPath(); cx.moveTo(...ant); };
    cv.onpointermove = e => { if (!on) return; const n = p(e); tam += Math.hypot(n[0] - ant[0], n[1] - ant[1]); ant = n; cx.lineTo(...n); cx.stroke(); };
    cv.onpointerup = cv.onpointercancel = () => { if (!on) return; on = false; if (tam > 40) { d._assina = () => cv.toDataURL('image/png'); SUJO = true; } };   // um toque sem querer não vale como assinatura
    $('#cAx').onclick = () => { delete d._assina; assina(); }; };
  assina(); pinta(); $$('#cfF [data-k]').forEach(el => el.oninput = () => { d[el.dataset.k] = el.value; SUJO = true; });
  const volta = () => campoLista(tid); ligaVolta(volta); $('#cV').onclick = () => sairTela(volta);
  if ($('#cP')) $('#cP').onclick = () => { if (SUJO || (d.assin && !d.assin.chave)) return toast('Salve a ficha antes de gerar o PDF.'); pdfCampo(t, [r]); };
  if ($('#cD')) $('#cD').onclick = async () => { if (!(await confirma('Excluir esta ficha?', 'Excluir'))) return; await excluirRegistro(r); SUJO = false; volta(); };
  if ($('#cO')) $('#cO').onclick = async () => {
    if (!d.setor.trim() || !d.funcao.trim()) return toast('Informe o setor e a função.');
    const nid = r ? r.id : uid(); $('#cO').disabled = true;
    if (aMinha && S.assSrc && !d._assina && !d.assin) d.assin = cadAss();
    const nova = (d.assin || {}).chave ? '' : ((d.assin || {})._src || (d._assina ? d._assina() : '')).split(',')[1] || ''; delete d._assina;
    if (nova) d.assin = { chave: await guardarMidia(nova, 'image/png', nid), por: S.user.nome, porId: S.user.id, em: hoje() };
    let caiu = false; if (!aMinha && (d.assin || {}).chave && (JSON.stringify(d) !== antes || d.riscos.some(x => x._src))) { d.assin = null; caiu = true; }   // mudou depois de assinada, por outra pessoa: precisa assinar de novo
    for (const x of d.riscos) if (x._src) { x.foto = await guardarMidia(x._src.split(',')[1], 'image/jpeg', nid); delete x._src; }
    for (const x of d.riscos) if (x.fds) { const l = []; for (const a of x.fds) l.push(a._b64 ? { chave: await guardarMidia(a._b64, a.mime, 'visita:' + t.empresa, `FDS - ${x.risco} - ${a.nome.replace(/^FDS /, "")}`), nome: a.nome, mime: a.mime, por: S.user.nome, em: hoje() } : a); if (l.length) x.fds = l; else delete x.fds; }
    await salvarRegistro('pgrcampo', nid, d.data || hoje(), d, t.empresa); SUJO = false; const n = faltaCampo(d);
    toast(caiu ? 'Ficha salva. Como o conteúdo mudou, o técnico precisa assinar de novo.' : (navigator.onLine ? 'Ficha salva' : 'Salva no aparelho. Será enviada quando houver internet') + (n.length ? `. Falta responder: ${n.slice(0, 3).join(', ')}${n.length > 3 ? '…' : ''}` : ''), 5000); volta();
  };
  window.scrollTo(0, 0);
}
/* tabela no formato do modelo da Romseg (PDF e cópia para o Word); "nf" traz o número da foto de cada agente */
function tabCampo(d, nf) {
  const td = 'border:1px solid #333;padding:4px 6px', th = td + ';background:#d9d9d9;text-align:center;font-size:8pt', x = v => `<td style="${td};text-align:center">${v ? 'X' : ''}</td>`, n = nf ? 13 : 12, nao = AG_PGR.filter(t => (d.nao || {})[t[0]]).map(t => t[1].toLowerCase());
  return `<table style="border-collapse:collapse;width:100%;font-size:9pt"><tbody><tr><td colspan="3" style="${td}"><b>SETOR:</b> ${esc(d.setor)}</td><td colspan="6" style="${td}"><b>FUNÇÃO:</b> ${esc(d.funcao)}</td><td colspan="${n - 9}" style="${td}"><b>QUANT.:</b> ${esc(d.quant)}</td></tr>
   <tr><td colspan="${n}" style="${td}"><b>CARACTERIZAÇÃO FÍSICA DAS INSTALAÇÕES:</b> ${esc(d.caract).replace(/\n/g, '<br>')}</td></tr>
   <tr><td rowspan="2" style="${th}"><b>TIPO</b></td><td rowspan="2" style="${th}"><b>AGENTE</b></td><td rowspan="2" style="${th}"><b>FONTE GERADORA</b></td><td colspan="7" style="${th}"><b>MEDIDAS DE CONTROLE EXISTENTES</b></td><td rowspan="2" style="${th}"><b>EXPOSIÇÃO</b></td><td rowspan="2" style="${th}"><b>MEDIÇÃO?</b></td>${nf ? `<td rowspan="2" style="${th}"><b>FOTO</b></td>` : ''}</tr>
   <tr>${MED_PGR.map(m => `<td style="${th}">${m[1]}</td>`).join('')}<td style="${th}">Outros</td></tr>
   ${ordAg(d).map(r => `<tr><td style="${td}">${esc(nomeTipoAg(r.tipo))}</td><td style="${td}">${esc(r.risco)}</td><td style="${td}">${esc(r.fonte)}</td>${MED_PGR.map(m => x(r.med[m[0]])).join('')}<td style="${td}">${esc(r.outros)}</td><td style="${td}">${esc(r.expo)}</td><td style="${td};text-align:center">${esc(r.medir)}</td>${nf ? `<td style="${td};text-align:center">${nf.get(r) || ''}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${n}" style="${td}">Nenhum agente registrado.</td></tr>`}
   ${nao.length ? `<tr><td colspan="${n}" style="${td}"><b>Nenhum agente identificado nas categorias:</b> ${nao.join(', ')}</td></tr>` : ''}</tbody></table>`;
}
async function pdfCampo(t, l) {
  const e = empresa(t.empresa) || {}; busy(true, 'Preparando…'); let m = {}; try { m = await obterMidias(l.flatMap(x => x.dados.riscos.map(y => y.foto).concat((x.dados.assin || {}).chave)).filter(Boolean)); } finally { busy(false); }
  const semFoto = l.some(x => x.dados.riscos.some(y => y.foto && !m[y.foto]) || ((x.dados.assin || {}).chave && !m[x.dados.assin.chave])); if (semFoto && !(await confirma('Algumas fotos ou assinaturas só estão disponíveis com internet. Gerar o PDF sem elas?', 'Gerar'))) return;
  await pdfHtml(`<div class="cdoc">${CSS_DOC}<style>.agf{display:flex;flex-wrap:wrap;gap:10px;margin-top:10px}.agf>div{width:31.8%;font-size:8.5pt}.agf img{width:100%;height:190px;object-fit:contain;background:#f3f6f5;display:block;margin-bottom:3px}</style>${l.map((x, i) => { const fo = ordAg(x.dados).filter(y => m[y.foto]), nf = new Map(fo.map((y, j) => [y, j + 1])), lin = []; for (let j = 0; j < fo.length; j += 3) lin.push(fo.slice(j, j + 3));
    return `<div class="${i ? 'quebra' : ''}"><div class="ch"><img src="img/logo-doc.png"><div><b style="font-size:12pt;text-align:center">FORMULÁRIO DE CAMPO PARA ELABORAÇÃO DO PROGRAMA DE GERENCIAMENTO DE RISCOS - PGR</b></div><span>${fmtD(x.dados.data)}</span></div>
    <table><tbody><tr><td style="width:26%"><b>EMPRESA</b></td><td>${esc(e.razao || nomeEmp(e))}</td></tr><tr><td><b>CNPJ</b></td><td>${esc(e.cnpj)}</td></tr><tr><td><b>TÉCNICO RESPONSÁVEL</b></td><td>${esc(nomeUsr(x.criadoPorId || S.user.id))}</td></tr>${x.dados.resp ? `<tr><td><b>ACOMPANHADO POR</b></td><td>${esc(x.dados.resp)}</td></tr>` : ''}</tbody></table>
    <p style="font-size:8.5pt">Obs.: Visita em campo na avaliação qualitativa dos riscos ocupacionais e participação dos colaboradores quanto à percepção de riscos ocupacionais existentes.</p>${tabCampo(x.dados, nf)}
    <p style="font-size:8pt;margin-top:8px"><b>Legenda – Exposição:</b> Eventual: até 30 min · Intermitente: até 400 min · Permanente/contínua: acima de 400 min</p>
    ${lin.map(g => `<div class="agf pq">${g.map(y => `<div><img src="${m[y.foto]}"><b>Foto ${nf.get(y)}</b> – ${esc(y.risco)}${y.fonte ? ' (' + esc(y.fonte) + ')' : ''}</div>`).join('')}</div>`).join('')}
    <div class="pq" style="width:300px;margin:22px auto 0;text-align:center;font-size:9pt"><div style="height:62px;display:flex;align-items:flex-end;justify-content:center">${m[(x.dados.assin || {}).chave] ? `<img src="${m[x.dados.assin.chave]}" style="max-height:62px;max-width:280px">` : ''}</div><div style="border-top:1px solid #333;padding-top:4px">${esc((x.dados.assin || {}).por || nomeUsr(x.criadoPorId || S.user.id))}<br><b>Técnico responsável</b>${(x.dados.assin || {}).em ? '<br>Assinado em ' + fmtD(x.dados.assin.em) : ''}</div></div></div>`; }).join('')}</div>`, 'Formulario_de_campo_PGR_' + nomeEmp(e).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) + '.pdf', true);
}

/* ===================== SOLICITAÇÕES PARA O CRONOGRAMA =====================
   Técnica, secretária ou administrador pede visita, treinamento, PGR ou medição com data e horário sugeridos.
   O administrador aloca (vira visita no cronograma) ou recusa com o motivo. */
const TIPOS_SOL = { 'Visita': '', 'Treinamento': 'Treinamento', 'Levantamento de PGR': 'Levantamento/atualização de PGR', 'Medições': 'Medições', 'Outro serviço': '' };   // tipo → atividade do cronograma
const MEDICOES = ['Calor', 'Ruído', 'Iluminância (lux)', 'Vibração', 'Agentes químicos', 'Outra'];
const alocSol = r => [r.dados.visita, r.dados.servico].filter(Boolean).map(id => S.registros.find(x => x.id === id && !x.excluido)).filter(Boolean);   // visita técnica e/ou serviços
const visitaSol = r => alocSol(r)[0];
const stSol = r => r.dados.status === 'Alocada' && !visitaSol(r) ? 'Pendente' : r.dados.status;   // foi excluída dos cronogramas: volta para a fila
const solTodas = () => S.registros.filter(r => r.modulo === 'solicitacao' && !r.excluido && empresa(r.empresa)).sort((a, b) => a.dados.data.localeCompare(b.dados.data) || a.dados.hora.localeCompare(b.dados.hora));
const solAbertas = () => perm().sol ? solTodas().filter(r => stSol(r) === 'Pendente') : [];
const txtSol = r => r.dados.tipo + (r.dados.detalhe ? ' · ' + r.dados.detalhe : '');
const quando = v => `${fmtD(v.dados.data)}${v.dados.hora ? ' às ' + v.dados.hora : v.dados.turno ? ', ' + v.dados.turno.toLowerCase() : ''}`;
const tagSol = r => { const s = stSol(r), v = visitaSol(r); return s === 'Alocada' ? `<span class="tag s-ok">Alocada: ${esc(quando(v))}</span>` : `<span class="tag ${{ Pendente: 's-ab', Recusada: 's-nc' }[s] || 's-na'}">${s === 'Pendente' ? 'Aguardando' : esc(s)}</span>`; };
let SOLF = 'abertas';
function solLista() {
  if (!perm().sol || ehTec()) return mural();
  VIEW = solLista; SUJO = false; menu('cal'); $('#empTopo').textContent = 'Solicitações';
  const l = SOLF === 'abertas' ? solAbertas() : (SOLF === 'minhas' ? solTodas().filter(r => r.criadoPorId === S.user.id) : solTodas()).reverse();
  $('#view').innerHTML = topo('Solicitações') + abasCrono('sol') + `
   <div class="toolbar"><select id="sF" aria-label="Filtro" style="flex:0 1 240px">${[['abertas', 'Aguardando alocação'], ['minhas', 'Feitas por mim'], ['todas', 'Todas']].map(([v, t]) => `<option value="${v}" ${SOLF === v ? 'selected' : ''}>${t}</option>`).join('')}</select><div class="sp"></div><button class="pri" id="sN">+ Nova solicitação</button></div>
   ${l.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Empresa</th><th class="hide-m">Observação</th><th>Sugestão</th><th class="hide-m">Pedido por</th><th>Situação</th></tr></thead><tbody>${l.map(r => { const p = stSol(r) === 'Pendente';
     return `<tr class="cl" data-id="${esc(r.id)}"><td><b>${esc(nomeEmp(empresa(r.empresa)))}</b><br><span class="hint">${esc(txtSol(r))}</span>${r._pendente ? ' <em class="i i-relogio" title="Ainda não enviada"></em>' : ''}</td><td class="hide-m">${esc(r.dados.obs) || '—'}</td><td style="white-space:nowrap" class="${p && r.dados.data < hoje() ? 'late' : ''}">${fmtD(r.dados.data)}<br>${esc(r.dados.hora)}</td><td class="hide-m">${esc(nomeUsr(r.criadoPorId))}</td>
     <td>${p && isAdm() ? `<button class="pri sm" data-al="${esc(r.id)}">Alocar</button>` : tagSol(r)}</td></tr>`; }).join('')}</tbody></table></div>` : `<div class="empty">${SOLF === 'abertas' ? 'Nenhuma solicitação aguardando alocação.' : 'Nenhuma solicitação.'}</div>`}`;
  ligaVolta(mural); ligaAbas();
  $('#sF').onchange = e => { SOLF = e.target.value; solLista(); }; $('#sN').onclick = () => solForm();
  const acha = id => S.registros.find(r => r.id === id);
  $$('[data-al]').forEach(b => b.onclick = e => { e.stopPropagation(); solAloca(acha(b.dataset.al)); });
  $$('tr[data-id]').forEach(t => t.onclick = () => solDet(acha(t.dataset.id)));
  window.scrollTo(0, 0);
}
/* o administrador escolhe o cronograma na hora de alocar: visita técnica, serviços ou os dois */
/* Compromissos da pessoa que batem com um horário, nos dois cronogramas. Vale o turno (manhã, tarde ou dia todo);
   entre dois lançamentos com início e fim informados, vale a hora exata. */
const faixaVis = d => ({ a: d.data, b: d.data, m: d.turno !== 'Tarde', t: d.turno !== 'Manhã' });
const faixaServ = d => {
  if (d.dataFim || !d.hora) return { a: d.data, b: fimServ(d), m: true, t: true };
  return { a: d.data, b: d.data, m: d.hora < '12:00', t: d.hora >= '12:00' || d.horaFim > '12:00', i: d.horaFim ? d.hora : '', f: d.horaFim };
};
const bateFaixa = (x, y) => x.a <= y.b && x.b >= y.a && (x.i && y.i ? x.i < y.f && x.f > y.i : (x.m && y.m) || (x.t && y.t));
function compromissos(pessoas, faixa, fora) {
  const uDe = p => p.u || (p.i && ((instrutores().find(i => i.id === p.i) || {}).dados || {}).usuario) || '', out = [];
  pessoas.forEach(p => {
    const usr = uDe(p), k = chPes(p), nome = curto(nomePes(p));
    if (usr) agenda().filter(v => v.dados.tecnico === usr && !fora.includes(v.id) && v.dados.status !== 'Não realizada' && bateFaixa(faixa, faixaVis(v.dados)))
      .forEach(v => out.push([nome, ehFolga(v.dados) ? rotSV(v.dados) + (v.dados.obs ? ' – ' + v.dados.obs : '') : 'Visita em ' + ondeVisita(v.dados), [fmtD(v.dados.data), v.dados.turno.toLowerCase(), v.dados.hora].filter(Boolean).join(', ')]));
    servicos().filter(s => !fora.includes(s.id) && !['Cancelado', 'Não realizado'].includes(stServ(s.dados)) && (s.dados.equipe || []).some(q => chPes(q) === k || (usr && uDe(q) === usr)) && bateFaixa(faixa, faixaServ(s.dados)))
      .forEach(s => out.push([nome, `${nomeServ(s.dados)} em ${nomeEmp(empresa(s.dados.empresa))}`, quandoServ(s.dados) + (s.dados.horaFim ? ' até ' + s.dados.horaFim : '')]));
  });
  return out;
}
/* Pergunta dentro do próprio formulário (que fica guardado por baixo): true = alocar mesmo assim */
function confirmaChoque(lista) {
  return new Promise(res => {
    const cx = $('#dlgB'), filhos = [...cx.children], antes = filhos.map(x => x.style.display); filhos.forEach(x => x.style.display = 'none');
    const b = document.createElement('div'), nomes = [...new Set(lista.map(x => x[0]))];
    b.innerHTML = `<h3 style="margin-top:0">${esc(nomes.join(' e '))} já ${nomes.length > 1 ? 'têm' : 'tem'} compromisso neste horário</h3>
     <div class="aviso" style="margin:0 0 12px">${lista.slice(0, 8).map(x => `<div style="margin:4px 0">${nomes.length > 1 ? `<b>${esc(x[0])}</b> · ` : ''}<b>${esc(x[1])}</b><br><span>${esc(x[2])}</span></div>`).join('')}${lista.length > 8 ? `<div>e mais ${lista.length - 8}</div>` : ''}</div>
     <p style="margin:0">Deseja alocar mesmo assim?</p><div class="dlgbar"><button type="button" id="xNao">Voltar e alterar</button><button type="button" class="pri" id="xSim">Alocar mesmo assim</button></div>`;
    cx.append(b);
    const sai = v => { b.remove(); filhos.forEach((x, i) => x.style.display = antes[i]); res(v); };
    $('#xNao').onclick = () => sai(false); $('#xSim').onclick = () => sai(true);
  });
}
function solAloca(r) {
  const serv = r.dados.tipo !== 'Visita' && !r.dados.tarefa;   // visita pedida por um processo: sugere o cronograma de visita técnica
  dialogo(`<h3 style="margin-top:0">Alocar em qual cronograma?</h3><p style="margin:0 0 12px"><b>${esc(nomeEmp(empresa(r.empresa)))}</b><br>${esc(txtSol(r))}</p><div class="opts" style="flex-direction:column;align-items:stretch">${[['v', 'Visita técnica'], ['s', 'Serviços'], ['d', 'Nos dois']].map(([v, t]) => `<label><input type="radio" name="oC" value="${v}" ${v === (serv ? 's' : 'v') ? 'checked' : ''}>${t}</label>`).join('')}</div><div class="dlgbar"><button id="oF">Cancelar</button><button class="pri" id="oS">Continuar</button></div>`, fim => {
    $('#oF').onclick = () => fim(); $('#oS').onclick = () => { const c = $('input[name=oC]:checked').value; fim(); if (c === 's') solServ(r); else solVisita(r, c === 'd' ? () => solServ(S.registros.find(x => x.id === r.id)) : null); };
  });
}
/* quem faz a visita pedida por um processo: o responsável pela etapa de visita */
const tecSol = r => { const t = r.dados.tarefa && S.registros.find(x => x.id === r.dados.tarefa && !x.excluido); return t ? respEt(t, 'visita') : r.criadoPorId; };
function solServ(r) {
  const d = r.dados, s = SERV_DE_SOL[d.tipo] || (d.tipo === 'Outro serviço' ? 'Outros' : ''), u = S.usuarios.find(x => x.id === tecSol(r) && (x.perfil === 'Técnico' || r.dados.tarefa));
  servForm(null, { empresa: r.empresa, servico: s, detalhe: d.detalhe, data: d.data, hora: d.hora, equipe: u ? [{ u: u.id, n: u.nome }] : [], obs: d.obs }, r);
}
function solVisita(r, depois) {
  const d = r.dados, at = TIPOS_SOL[d.tipo];
  agendaForm(null, { data: d.data, hora: d.hora, turno: d.diaTodo ? 'Dia todo' : d.hora < '12:00' ? 'Manhã' : 'Tarde', tecnico: tecnicos().some(u => u.id === tecSol(r)) ? tecSol(r) : '', empresas: [r.empresa], atividades: at ? [at] : [], obs: [d.detalhe, d.obs].filter(Boolean).join(' – ') }, r, depois);
}
function solDet(r) {
  const d = r.dados, s = stSol(r), als = alocSol(r), v = als[0], meu = r.criadoPorId === S.user.id, p = s === 'Pendente';
  dialogo(`<h3 style="margin-top:0">${esc(d.tipo)}</h3><p style="margin:0 0 4px"><b>${esc(nomeEmp(empresa(r.empresa)))}</b></p>${d.detalhe ? `<p style="margin:0 0 4px">${esc(d.detalhe)}</p>` : ''}
   <p>Sugestão: <b>${fmtD(d.data)} às ${esc(d.hora)}</b>${d.diaTodo ? ' · dia todo' : ''}<br><span class="hint">Pedido por ${esc(nomeUsr(r.criadoPorId))} em ${fmtD(diaLocal(r.criado))}</span></p>${d.obs ? `<p>${esc(d.obs)}</p>` : ''}
   <p>${tagSol(r)}</p>${als.map(a => `<p class="hint">${a.modulo === 'servico' ? 'Serviços: ' + esc(quandoServ(a.dados)) + ' · ' + esc(equipeServ(a.dados)) : 'Visita técnica: ' + esc(quando(a)) + ' · ' + esc(nomeUsr(a.dados.tecnico))}</p>`).join('')}${d.status === 'Alocada' && !v ? '<p class="hint">O lançamento foi excluído do cronograma e a solicitação voltou para a fila.</p>' : ''}${s === 'Recusada' ? `<p><b>Motivo:</b> ${esc(d.motivo)}<br><span class="hint">Por ${esc(d.decididoPor)}</span></p>` : ''}
   <div class="dlgbar"><button id="sX">Fechar</button>${v && !ehTec() ? '<button id="sV">Ver no cronograma</button>' : ''}${d.status === 'Pendente' && (meu || isAdm()) ? '<button class="dan" id="sC">Cancelar pedido</button><button id="sE">Editar</button>' : ''}${p && isAdm() ? '<button class="dan" id="sR">Recusar</button><button class="pri" id="sA">Alocar</button>' : ''}</div>`, fim => {
    const muda = async x => { await salvarRegistro('solicitacao', r.id, d.data, Object.assign({}, d, x)); if (VIEW) VIEW(); };
    $('#sX').onclick = () => fim(); if ($('#sV')) $('#sV').onclick = () => { fim(); if (v.modulo === 'servico') { SM = v.dados.data.slice(0, 7); servicosMes(); } else { CW = segunda(v.dados.data); cronograma(); } };
    if ($('#sE')) $('#sE').onclick = () => { fim(); solForm(r); }; if ($('#sA')) $('#sA').onclick = () => { fim(); solAloca(r); };
    if ($('#sC')) $('#sC').onclick = async () => { fim(); if (!(await confirma('Cancelar esta solicitação?', 'Cancelar pedido'))) return; await muda({ status: 'Cancelada' }); toast('Solicitação cancelada'); };
    if ($('#sR')) $('#sR').onclick = () => { fim(); dialogo('<h3 style="margin-top:0">Recusar solicitação</h3><div class="f"><label>Motivo *</label><textarea id="sM"></textarea></div><p class="hint">Quem pediu vê o motivo no mural.</p><div class="dlgbar"><button id="sN2">Voltar</button><button class="pri" id="sO">Recusar</button></div>', f2 => {
      $('#sN2').onclick = () => f2(); $('#sO').onclick = async () => { const m = $('#sM').value.trim(); if (!m) return toast('Escreva o motivo.'); f2(); await muda({ status: 'Recusada', motivo: m, visita: '' }); toast('Solicitação recusada'); }; }); };
  });
}
function solForm(r, emp, tipoIni, proc) {   // proc: processo que pediu a visita; o administrador já segue para o cronograma
  const d = r ? r.dados : { tipo: tipoIni || 'Visita', detalhe: '', data: '', hora: '', diaTodo: false, obs: '' }; let e = r ? r.empresa : emp || '';
  const med = d.tipo === 'Medições' ? d.detalhe.split(', ') : [];
  dialogo(`<h3 style="margin-top:0">${r ? 'Editar solicitação' : 'Nova solicitação'}</h3><div class="in2">
    <div class="f"><label>O que você precisa?</label><div class="opts">${Object.keys(TIPOS_SOL).map(t => `<label><input type="radio" name="sT" value="${t}" ${d.tipo === t ? 'checked' : ''}>${t}</label>`).join('')}</div></div>
    <div class="f"><label>Empresa *</label><div id="sEc"></div>${r ? '' : '<input id="sQ" placeholder="Buscar empresa…" autocomplete="off"><div id="sQr"></div>'}</div>
    <div class="f" id="sMd"><label>Quais medições? *</label><div class="opts">${MEDICOES.map(m => `<label><input type="checkbox" name="sMe" value="${m}" ${med.includes(m) ? 'checked' : ''}>${m}</label>`).join('')}</div></div>
    <div class="f" id="sTx"><label id="sTl"></label><input id="sD" list="sLt" autocomplete="off" value="${d.tipo === 'Medições' ? '' : esc(d.detalhe)}"><datalist id="sLt">${INT_TIPOS.treino.sug.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>
    <div class="duo"><div class="f"><label>Data sugerida *</label><input type="date" id="sDt" value="${esc(d.data)}" min="${hoje()}"></div><div class="f"><label>Horário sugerido *</label><input type="time" id="sH" value="${esc(d.hora)}"></div></div>
    <div class="opts"><label><input type="checkbox" id="sAll" ${d.diaTodo ? 'checked' : ''}>Precisa do dia todo</label></div>
    <div class="f"><label>Observação</label><textarea id="sOb" style="min-height:60px" placeholder="Ex.: contato no local, nº de participantes, setores">${esc(d.obs)}</textarea></div></div>
   <div class="dlgbar"><button id="sF2">Fechar</button><button class="pri" id="sG">${r ? 'Salvar' : 'Enviar solicitação'}</button></div>`, fim => {
    const tipo = () => $('input[name=sT]:checked').value, chip = () => { $('#sEc').innerHTML = e ? `<span class="chip">${esc(nomeEmp(empresa(e)))}</span>` : ''; };
    const modo = () => { const t = tipo(); $('#sMd').hidden = t !== 'Medições'; $('#sTx').hidden = t === 'Medições'; $('#sTl').textContent = t === 'Treinamento' ? 'Qual treinamento? *' : t === 'Visita' ? 'Motivo da visita *' : t === 'Outro serviço' ? 'Qual serviço? *' : 'Detalhe (opcional)'; $('#sD').setAttribute('list', t === 'Treinamento' ? 'sLt' : ''); };
    $$('input[name=sT]').forEach(x => x.onchange = modo); modo(); chip(); if (!r) buscaEmpresa('#sQ', '#sQr', id => { e = id; chip(); });
    $('#sF2').onclick = () => fim();
    $('#sG').onclick = async () => {
      const t = tipo(), det = t === 'Medições' ? $$('input[name=sMe]:checked').map(x => x.value).join(', ') : $('#sD').value.trim(), n = { tipo: t, detalhe: det, data: $('#sDt').value, hora: $('#sH').value, diaTodo: $('#sAll').checked, obs: $('#sOb').value.trim() };
      if (!e) return toast('Escolha a empresa.'); if (!det && t !== 'Levantamento de PGR') return toast(t === 'Medições' ? 'Marque as medições.' : t === 'Treinamento' ? 'Informe o treinamento.' : t === 'Outro serviço' ? 'Informe qual é o serviço.' : 'Informe o motivo da visita.');
      if (!n.data || !n.hora) return toast('Sugira a data e o horário.'); if (n.data < hoje()) return toast('A data sugerida já passou.');
      const nv = await salvarRegistro('solicitacao', r && r.id, n.data, Object.assign({}, r ? d : Object.assign({ status: 'Pendente', visita: '', motivo: '' }, proc ? { tarefa: proc } : {}), n), e);
      fim(); toast(navigator.onLine ? 'Solicitação enviada' : 'Salva no aparelho. Será enviada quando houver internet.', 4000); if (VIEW) VIEW(); if (proc && isAdm()) solAloca(S.registros.find(x => x.id === nv.id));
    };
  });
}

/* ===================== CRONOGRAMA DE SERVIÇOS =====================
   Calendário mensal: empresa, serviço e quem vai (uma ou mais pessoas: equipe, instrutores ou gente de fora).
   O administrador monta; quem está escalado confirma pelo mural; os demais só consultam. */
const SERVICOS = ['Treinamento', 'Medições', 'PGR', 'PCMSO', 'LTCAT', 'Laudo de insalubridade', 'Laudo de periculosidade', 'AET (ergonomia)', 'Auditoria', 'CIPA', 'Palestra / SIPAT', 'Perícia'].sort((a, b) => a.localeCompare(b, 'pt-BR')).concat('Outros');
const SERV_DE_SOL = { 'Treinamento': 'Treinamento', 'Levantamento de PGR': 'PGR', 'Medições': 'Medições' };
const corServ = s => s === 'Treinamento' ? '#e0f1ea' : s === 'Medições' ? '#fdf0d5' : /^(PGR|PCMSO|LTCAT)$/.test(s) ? '#e1ecf7' : /^(Laudo|AET|Perícia)/.test(s) ? '#ede6f5' : '#ecf0ee';
const servicos = () => S.registros.filter(r => r.modulo === 'servico' && !r.excluido).sort((a, b) => a.dados.data.localeCompare(b.dados.data) || (a.dados.hora || '99').localeCompare(b.dados.hora || '99'));
const fimServ = d => d.dataFim || d.data, stServ = d => d.status || 'Previsto';
const nomeServ = d => (d.servico === 'Outros' ? d.detalhe || 'Outros' : d.servico + (d.detalhe ? ' · ' + d.detalhe : ''));
const chPes = p => p.u ? 'u:' + p.u : p.i ? 'i:' + p.i : 'n:' + norm(p.n).trim();
const nomePes = p => (p.u && nomeUsr(p.u) !== '—' ? nomeUsr(p.u) : p.i && (instrutores().find(x => x.id === p.i) || {}).dados ? instrutores().find(x => x.id === p.i).dados.nome : p.n) || '—';
const curto = n => { const p = String(n).trim().split(/\s+/); return p.length > 1 ? p[0] + ' ' + p[p.length - 1] : p[0]; };
const equipeServ = d => (d.equipe || []).map(p => curto(nomePes(p))).join(', ');
const estouNo = d => (d.equipe || []).some(p => p.u === S.user.id || (p.i && ((instrutores().find(x => x.id === p.i) || {}).dados || {}).usuario === S.user.id));
const quandoServ = d => fmtD(d.data) + (d.dataFim ? ' a ' + fmtD(d.dataFim) : '') + (d.hora ? ' às ' + d.hora : '');
const tagServ = d => { const s = stServ(d); return s === 'Previsto' ? fimServ(d) < hoje() ? '<span class="tag s-ab">Confirmar</span>' : `<span class="tag s-na">${fmtD(d.data).slice(0, 5)}</span>` : `<span class="tag ${s === 'Realizado' ? 's-ok' : 's-nc'}">${esc(s)}</span>`; };
let SM = '', SVF = { s: '', p: '' };
function servicosMes() {
  if (ehTec() || ehCliente()) return mural();
  VIEW = servicosMes; SUJO = false; menu('cal'); $('#empTopo').textContent = 'Serviços';
  SM = SM || hoje().slice(0, 7); const gere = perm().agenda === true, h = hoje(), ini = SM + '-01', ult = fimMes(SM), muda = n => { const d = new Date(Date.UTC(+SM.slice(0, 4), +SM.slice(5) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const doMes = servicos().filter(r => r.dados.data <= ult && fimServ(r.dados) >= ini), pes = new Map(); doMes.forEach(r => (r.dados.equipe || []).forEach(p => pes.set(chPes(p), nomePes(p))));
  if (SVF.p && !pes.has(SVF.p)) SVF.p = '';
  const l = doMes.filter(r => (!SVF.s || r.dados.servico === SVF.s) && (!SVF.p || (r.dados.equipe || []).some(p => chPes(p) === SVF.p)));
  const no = iso => l.filter(r => r.dados.data <= iso && fimServ(r.dados) >= iso);
  const box = r => { const d = r.dados, s = stServ(d); return `<div class="sv ${s === 'Cancelado' || s === 'Não realizado' ? 'canc' : ''}" style="background:${corServ(d.servico)}" data-sv="${esc(r.id)}"><b>${esc(nomeEmp(empresa(d.empresa)))}</b><span>${esc(nomeServ(d))}</span><small>${esc([d.hora, equipeServ(d)].filter(Boolean).join(' · '))}</small>${s !== 'Previsto' ? `<em>${s === 'Realizado' ? '✔ ' : '✖ '}${esc(s)}</em>` : ''}${r._pendente ? '<em class="i i-relogio" title="Ainda não enviado"></em>' : ''}</div>`; };
  const sems = []; for (let d = segunda(ini); d <= ult; d = addDias(d, 7)) sems.push(Array.from({ length: 7 }, (_, i) => addDias(d, i)));
  const op = (v, t, s) => `<option value="${esc(v)}" ${s === v ? 'selected' : ''}>${esc(t)}</option>`, dn = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
  const dias = []; for (let d = ini; d <= ult; d = addDias(d, 1)) if (no(d).length) dias.push(d);
  $('#view').innerHTML = topo('Cronograma de serviços') + abasCrono('serv') + `
   <div class="toolbar"><button id="mA" aria-label="Mês anterior"><em class="i i-volta"></em></button><b style="min-width:160px;text-align:center">${mesExt(SM)}</b><button id="mP" aria-label="Próximo mês"><em class="i i-vai"></em></button><button id="mH">Hoje</button><div class="sp"></div>${gere ? '<button class="pri" id="mN">+ Serviço</button>' : ''}<button id="mI"><em class="i i-print"></em> Imprimir mês</button></div>
   <div class="toolbar"><select id="mS" aria-label="Filtrar por serviço" style="flex:0 1 240px">${op('', 'Todos os serviços', SVF.s)}${SERVICOS.map(s => op(s, s, SVF.s)).join('')}</select><select id="mQ" aria-label="Filtrar por pessoa" style="flex:0 1 240px">${op('', 'Todas as pessoas', SVF.p)}${[...pes].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR')).map(([k, n]) => op(k, n, SVF.p)).join('')}</select></div>
   <section class="bloco so-desk"><div style="overflow:auto"><table class="mes"><thead><tr>${dn.map(n => `<th>${n}</th>`).join('')}</tr></thead><tbody>${sems.map(s => `<tr>${s.map(d => `<td class="${d.slice(0, 7) !== SM ? 'fora' : ''} ${d === h ? 'hj' : ''}" ${d.slice(0, 7) === SM ? `data-dd="${d}"` : ''}>${d.slice(0, 7) === SM ? `<i class="nd">${+d.slice(8)}</i>${no(d).map(box).join('')}` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${gere ? '<p class="hint">Toque num dia para lançar; toque num serviço para alterar.</p>' : '<p class="hint">Só o administrador altera o cronograma.</p>'}</section>
   <section class="bloco so-cel">${dias.length ? dias.map(d => `<div class="dia ${d === h ? 'hj' : ''}"><b>${dn[difDias(segunda(d), d)]} ${d.slice(8)}${d === h ? ' · hoje' : ''}</b>${no(d).map(box).join('')}</div>`).join('') : '<div class="empty">Nenhum serviço neste mês.</div>'}</section>`;
  ligaVolta(mural); ligaAbas();
  $('#mA').onclick = () => { SM = muda(-1); servicosMes(); }; $('#mP').onclick = () => { SM = muda(1); servicosMes(); }; $('#mH').onclick = () => { SM = ''; servicosMes(); };
  $('#mS').onchange = e => { SVF.s = e.target.value; servicosMes(); }; $('#mQ').onchange = e => { SVF.p = e.target.value; servicosMes(); };
  if ($('#mN')) $('#mN').onclick = () => servForm(null, { data: h.slice(0, 7) === SM ? h : ini });
  $('#mI').onclick = () => imprimir(cabRel('Cronograma de serviços', mesExt(SM) + (SVF.s ? ' · ' + SVF.s : '') + (SVF.p ? ' · ' + pes.get(SVF.p) : '')) + $('table.mes').outerHTML + '</div>');
  $$('#view [data-sv]').forEach(b => b.onclick = e => { e.stopPropagation(); abrirServ(S.registros.find(r => r.id === b.dataset.sv)); });
  if (gere) $$('#view [data-dd]').forEach(t => t.onclick = () => servForm(null, { data: t.dataset.dd }));
}
function abrirServ(r) { if (!r) return; if (perm().agenda === true) return servForm(r); servVer(r); }
/* quem está escalado confirma; os demais só veem */
function servVer(r) {
  const d = r.dados, meu = estouNo(d), s = stServ(d);
  dialogo(`<h3 style="margin-top:0">${esc(nomeServ(d))}</h3><p style="margin:0 0 4px"><b>${esc(nomeEmp(empresa(d.empresa)))}</b></p><p>${esc(quandoServ(d))}${d.horaFim ? ' até ' + esc(d.horaFim) : ''}${d.local ? '<br>' + esc(d.local) : ''}<br><span class="hint">Equipe: ${esc((d.equipe || []).map(nomePes).join(', ') || '—')}</span></p>${d.obs ? `<p>${esc(d.obs)}</p>` : ''}${s !== 'Previsto' ? `<p>${tagServ(d)}${d.motivo ? ' ' + esc(d.motivo) : ''}</p>` : ''}
   ${meu && s !== 'Cancelado' ? '<div class="f"><label for="vM">Motivo (se não foi realizado)</label><input id="vM" maxlength="300"></div>' : ''}
   <div class="dlgbar"><button id="vF">Fechar</button>${meu && s !== 'Cancelado' ? '<button id="vN">Não foi realizado</button><button class="pri" id="vS">Foi realizado</button>' : ''}</div>`, fim => {
    $('#vF').onclick = () => fim(); if (!$('#vS')) return;
    const g = async (status, motivo) => { if (status === 'Realizado' ? fimServ(d) > hoje() : d.data > hoje()) return toast(d.data > hoje() ? 'Este serviço ainda não aconteceu.' : `O serviço vai até ${fmtD(d.dataFim)}. Confirme no último dia.`, 5000); await salvarRegistro('servico', r.id, d.data, Object.assign({}, d, { status, motivo, confirmadoPor: S.user.nome, confirmadoEm: hoje() }), '*'); fim(); toast('Serviço confirmado'); if (VIEW) VIEW(); };
    $('#vS').onclick = () => g('Realizado', ''); $('#vN').onclick = () => { const m = $('#vM').value.trim(); if (!m) return toast('Escreva o motivo.'); g('Não realizado', m); };
  });
}
function servForm(r, pre, sol) {
  const d = r ? r.dados : Object.assign({ empresa: '', servico: '', detalhe: '', data: hoje(), dataFim: '', hora: '', horaFim: '', equipe: [], local: '', obs: '', status: 'Previsto' }, pre || {});
  let emp = d.empresa; const eq = (d.equipe || []).map(p => Object.assign({}, p));
  const us = S.usuarios.filter(u => u.ativo === 'Sim' && u.perfil !== 'Cliente'), ins = instrutores().filter(i => !i.dados.usuario || !us.some(u => u.id === i.dados.usuario));
  const ops = us.map(u => ['u:' + u.id, u.nome]).concat(ins.map(i => ['i:' + i.id, i.dados.nome + ' (instrutor)'])).sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
  dialogo(`<h3 style="margin-top:0">${r ? 'Serviço programado' : sol ? 'Alocar em serviços' : 'Programar serviço'}</h3>
   ${sol ? `<div class="cdim" style="margin-bottom:12px"><b>${esc(txtSol(sol))}</b><br>Sugestão de ${esc(nomeUsr(sol.criadoPorId))}: <b>${fmtD(sol.dados.data)} às ${esc(sol.dados.hora)}</b></div>` : ''}
   <div class="in2"><div class="f"><label>Empresa *</label><div id="gE"></div><input id="gQ" placeholder="Buscar empresa…" autocomplete="off"><div id="gR"></div></div>
    <div class="duo"><div class="f"><label for="gS">Serviço *</label><select id="gS"><option value="">Escolha</option>${SERVICOS.map(s => `<option ${d.servico === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div><div class="f"><label for="gD" id="gDl">Detalhe</label><input id="gD" list="gL" autocomplete="off" maxlength="200" value="${esc(d.detalhe)}"><datalist id="gL">${INT_TIPOS.treino.sug.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div></div>
    <div class="duo"><div class="f"><label for="gI">Data *</label><input type="date" id="gI" value="${esc(d.data)}"></div><div class="f"><label for="gT">Término (se tiver mais de um dia)</label><input type="date" id="gT" value="${esc(d.dataFim)}"></div></div>
    <div class="duo"><div class="f"><label for="gH">Início</label><input type="time" id="gH" value="${esc(d.hora)}"></div><div class="f"><label for="gF">Fim</label><input type="time" id="gF" value="${esc(d.horaFim)}"></div></div>
    <div class="f"><label for="gP">Quem vai *</label><div id="gC"></div><select id="gP"><option value="">Incluir pessoa…</option>${ops.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('')}<option value="fora">Alguém de fora…</option></select><div id="gX" hidden style="display:flex;gap:8px;margin-top:8px"><input id="gN" placeholder="Nome da pessoa de fora" maxlength="80"><button type="button" class="sm" id="gNa">Incluir</button></div><div id="gW"></div></div>
    <div class="f"><label for="gO">Local</label><input id="gO" maxlength="200" value="${esc(d.local)}"></div><div class="f"><label for="gB">Observação</label><textarea id="gB" style="min-height:60px">${esc(d.obs)}</textarea></div>
    ${r ? `<div class="f"><label for="gZ">Situação</label><select id="gZ">${['Previsto', 'Realizado', 'Não realizado', 'Cancelado'].map(s => `<option ${stServ(d) === s ? 'selected' : ''}>${s}</option>`).join('')}</select>${d.confirmadoPor ? `<p class="hint" style="margin:6px 0 0">Confirmado por ${esc(d.confirmadoPor)} em ${fmtD(d.confirmadoEm)}${d.motivo ? ': ' + esc(d.motivo) : ''}</p>` : ''}</div>` : ''}</div>
   <div class="dlgbar">${r ? '<button class="dan" id="gDel">Excluir</button><div style="flex:1"></div>' : ''}<button id="gFe">Fechar</button><button class="pri" id="gSv">Salvar</button></div>`, fim => {
    const x = $('#gX'); x.style.display = 'none'; x.hidden = false;
    const chipE = () => { $('#gE').innerHTML = emp ? `<span class="chip">${esc(nomeEmp(empresa(emp)))}</span>` : ''; };
    /* avisa, sem impedir, quem já tem compromisso nos mesmos dias, nos dois cronogramas */
    const choque = () => { const a = $('#gI').value, b = $('#gT').value || a; if (!a) return; const out = [];
      eq.forEach(p => { const k = chPes(p), usr = p.u || ((instrutores().find(i => i.id === p.i) || {}).dados || {}).usuario;
        servicos().filter(s => (!r || s.id !== r.id) && !['Cancelado', 'Não realizado'].includes(stServ(s.dados)) && s.dados.data <= b && fimServ(s.dados) >= a && (s.dados.equipe || []).some(q => chPes(q) === k)).forEach(s => out.push(`${curto(nomePes(p))}: ${nomeServ(s.dados)} em ${nomeEmp(empresa(s.dados.empresa))} (${quandoServ(s.dados)})`));
        if (usr) agenda().filter(v => v.dados.tecnico === usr && v.dados.data >= a && v.dados.data <= b).forEach(v => out.push(`${curto(nomePes(p))}: ${ehFolga(v.dados) ? rotSV(v.dados).toLowerCase() : 'visita em ' + ondeVisita(v.dados)} (${fmtD(v.dados.data)}, ${v.dados.turno.toLowerCase()})`)); });
      $('#gW').innerHTML = out.length ? `<div class="aviso" style="margin:10px 0 0"><b>Já tem compromisso:</b><br>${out.slice(0, 6).map(esc).join('<br>')}${out.length > 6 ? `<br>e mais ${out.length - 6}` : ''}</div>` : ''; };
    const chips = () => { $('#gC').innerHTML = eq.map((p, i) => `<span class="chip">${esc(nomePes(p))} <a href="#" data-gx="${i}" aria-label="Retirar">✕</a></span>`).join(''); $$('#gC [data-gx]').forEach(a => a.onclick = e => { e.preventDefault(); eq.splice(+a.dataset.gx, 1); chips(); }); choque(); };
    const inclui = p => { if (!eq.some(q => chPes(q) === chPes(p))) eq.push(p); chips(); };
    const rot = () => { const s = $('#gS').value; $('#gDl').textContent = s === 'Treinamento' ? 'Qual treinamento? *' : s === 'Outros' ? 'Qual serviço? *' : 'Detalhe'; $('#gD').setAttribute('list', s === 'Treinamento' ? 'gL' : ''); };
    chipE(); chips(); rot(); buscaEmpresa('#gQ', '#gR', id => { emp = id; chipE(); });
    $('#gS').onchange = rot; $('#gI').onchange = $('#gT').onchange = choque;
    $('#gP').onchange = e => { const v = e.target.value; e.target.value = ''; if (v === 'fora') { x.style.display = 'flex'; return $('#gN').focus(); } if (v) inclui(v[0] === 'u' ? { u: v.slice(2), n: nomeUsr(v.slice(2)) } : { i: v.slice(2), n: ins.find(i => i.id === v.slice(2)).dados.nome }); };
    $('#gNa').onclick = () => { const n = $('#gN').value.trim(); if (!n) return toast('Escreva o nome.'); $('#gN').value = ''; x.style.display = 'none'; inclui({ n }); };
    $('#gFe').onclick = () => fim();
    if ($('#gDel')) $('#gDel').onclick = async () => { if (!(await confirma('Excluir este serviço do cronograma?', 'Excluir'))) return; await excluirRegistro(r); toast('Excluído'); if (VIEW) VIEW(); };
    $('#gSv').onclick = async () => {
      const n = Object.assign({}, d, { empresa: emp, servico: $('#gS').value, detalhe: $('#gD').value.trim(), data: $('#gI').value, dataFim: $('#gT').value, hora: $('#gH').value, horaFim: $('#gF').value, equipe: eq, local: $('#gO').value.trim(), obs: $('#gB').value.trim(), status: r ? $('#gZ').value : 'Previsto' });
      if (!emp) return toast('Escolha a empresa.'); if (!n.servico) return toast('Escolha o serviço.'); if (!n.detalhe && (n.servico === 'Treinamento' || n.servico === 'Outros')) return toast(n.servico === 'Outros' ? 'Informe qual é o serviço.' : 'Informe o treinamento.');
      if (!n.data) return toast('Informe a data.'); if (n.dataFim && n.dataFim < n.data) return toast('O término não pode ser antes do início.'); if (n.dataFim === n.data) n.dataFim = ''; if (n.dataFim && difDias(n.data, n.dataFim) > 60) return toast('O serviço pode ter até 60 dias. Confira o término.');
      if (!n.dataFim && n.hora && n.horaFim && n.horaFim <= n.hora) return toast('O horário de fim precisa ser depois do início.'); if ($('#gN').value.trim()) return toast('Toque em Incluir para acrescentar a pessoa de fora.'); if (!eq.length) return toast('Inclua pelo menos uma pessoa.');
      if (n.status === 'Previsto' || n.status !== stServ(d)) { n.motivo = ''; n.confirmadoPor = n.status === 'Previsto' ? '' : S.user.nome; n.confirmadoEm = n.status === 'Previsto' ? '' : hoje(); }
      if (sol) { const ch = compromissos(eq, faixaServ(n), alocSol(sol).map(x => x.id)); if (ch.length && !(await confirmaChoque(ch))) return; }
      const nv = await salvarRegistro('servico', r && r.id, n.data, n, '*');
      if (sol) await salvarRegistro('solicitacao', sol.id, sol.dados.data, Object.assign({}, sol.dados, { status: 'Alocada', servico: nv.id, motivo: '' }));
      fim(); toast(sol ? 'Solicitação alocada em serviços' : 'Cronograma atualizado'); if (VIEW) VIEW();
    };
  });
}

/* ===================== PENDÊNCIAS DO CLIENTE =====================
   O que ficou começado e não terminado numa empresa. Parte o portal detecta sozinho (inspeção, auditoria, RIO, CIPA, visita);
   parte a técnica registra ao confirmar a visita ou na tela da empresa. Vale para administrador e técnicos. */
const DIAS_PARADA = 15;   // sem prazo, fica em destaque depois de tantos dias parada
const doCliente = r => (S.usuarios.find(u => u.id === r.criadoPorId) || {}).perfil === 'Cliente';
const podePend = () => isAdm() || (S.user || {}).perfil === 'Técnico';
const opRespPend = (sel, sec) => S.usuarios.filter(u => u.ativo === 'Sim' && (u.perfil === 'Técnico' || (sec && u.perfil === 'Secretária') || u.perfil === 'Administrador')).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(u => `<option value="${esc(u.id)}" ${u.id === (sel || S.user.id) ? 'selected' : ''}>${esc(u.nome)}</option>`).join('');
const diaLocal = iso => { if (!iso) return hoje(); const x = new Date(iso); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10); };
const ordPend = (a, b) => (b.dest - a.dest) || (b.atrasada - a.atrasada) || b.dias - a.dias;
const haDias = n => n <= 0 ? 'hoje' : n === 1 ? 'há 1 dia' : `há ${n} dias`;
const tagPend = x => x.atrasada ? `<span class="tag s-nc">${x.prazo ? 'Prazo ' + fmtD(x.prazo).slice(0, 5) : 'Atrasada'}</span>` : x.dest ? `<span class="tag s-nc">Parada ${haDias(x.dias)}</span>` : `<span class="tag s-ab">${x.prazo ? 'Até ' + fmtD(x.prazo).slice(0, 5) : haDias(x.dias)}</span>`;
function pendencias(empId) {
  const h = hoje(), out = [], regs = S.registros.filter(r => !r.excluido && r.empresa === empId);
  const nome = r => { const n = nomeUsr(r.criadoPorId); return n === '—' ? r.criadoPor || '—' : n; };
  const add = (tipo, r, txt, quemId, quem, x = {}) => { const dias = Math.max(0, difDias(x.desde || diaLocal(r.atualizado || r.criado), h)), atrasada = x.prazo ? x.prazo < h : !!x.atrasada;
    out.push({ tipo, r, txt, quemId, quem, dias, prazo: x.prazo || '', atrasada, dest: atrasada || (!x.prazo && dias >= DIAS_PARADA) }); };
  // ações do plano, dos RIOs, das auditorias e da CIPA com responsável da equipe: uma linha para cada, até concluir
  const acs = acoesIntegradas(empId).filter(x => !feitaAc(x)).map(x => ({ x, u: respEquipe(x.a.responsavel) })), semEq = new Set(acs.filter(y => !y.u).map(y => y.x.r.id));
  acs.filter(y => y.u).forEach(({ x, u }) => { add('acao', x.r, `${x.a.acao} (${fonteAc(x)})`, u.id, u.nome, { prazo: x.a.prazo, desde: diaLocal(x.r.criado) }); out[out.length - 1].ac = x; });
  regs.forEach(r => {
    const d = r.dados;
    if (r.modulo === 'inspecao' && d.status !== 'Finalizada') add('inspecao', r, `Inspeção de ${fmtD(d.data)} não finalizada (${modeloCL(d).nome})`, r.criadoPorId, nome(r));
    if (r.modulo === 'auditoria' && d.status !== 'Finalizada' && !doCliente(r)) add('auditoria', r, `Olhar Seguro de ${fmtD(d.data)} não finalizado`, r.criadoPorId, nome(r));
    if (r.modulo === 'rio' && (rioAb(d).length ? semEq.has(r.id) : !rioPlano(d).length)) {   // com todas as ações abertas já listadas por responsável, o resumo do RIO não repete
      const ab = rioAb(d); add('rio', r, `RIO ${numStr(d)}: ${ab.length ? (ab.length === 1 ? '1 ação' : ab.length + ' ações') + ' em aberto' : 'sem plano de ação'}`, r.criadoPorId, nome(r), { atrasada: ab.some(a => a.termino && a.termino < h) }); }
    if (r.modulo === 'cipa' && (d.tipo || 'processo') === 'processo') {
      const pz = prazoEstab(d); if (pz && pz.fim < h) return;
      const reus = reunioesDe(r.id), et = etapasCipa(Object.assign(procBlank(), comMandato(d, r.empresa)), reus), atr = ETAPAS_CIPA.filter((_, i) => et[i] === 'atr');
      if (atr.length) add('cipa', r, `${d.primeira ? 'Primeira CIPA' : 'CIPA ' + (d.gestao || '')}: atrasado em ${atr.join(', ').toLowerCase()}`, r.criadoPorId, nome(r), { atrasada: true });
      else if (!pz && difDias(diaLocal(r.atualizado || r.criado), h) >= DIAS_PARADA) add('cipa', r, `${d.primeira ? 'Primeira CIPA' : 'CIPA ' + (d.gestao || '')}: processo parado`, r.criadoPorId, nome(r));
    }
    if (r.modulo === 'tarefa' && d.status === 'Em andamento' && d.tipo === 'pgr') { const et = etapasTar(r), v = et.find(x => x.k === 'visita'); faltaVis(r, et).forEach(f => add('tarefa', r, `${modTar(d).nome}: ${f.charAt(0).toLowerCase() + f.slice(1)}`, respEt(r, 'visita'), nomeEt(r, 'visita'), { prazo: v.prazo, desde: v.fim })); }
    if (r.modulo === 'tarefa' && d.status === 'Em andamento') { const a = etapasTar(r).find(x => !x.fim); if (a) add('tarefa', r, `${modTar(d).nome}: ${a.nome}`, respEt(r, a.k), nomeEt(r, a.k), { prazo: a.prazo, desde: a.ini }); }
    if (r.modulo === 'pendencia' && d.status !== 'Concluída') add('pendencia', r, d.texto, d.resp || r.criadoPorId, (d.externo ? 'Aguardando ' + d.externo + ' · acompanha: ' : '') + (d.resp ? nomeUsr(d.resp) : nome(r)), { prazo: d.prazo, desde: d.aberta });
  });
  agenda().filter(r => r.dados.tecnico && !ehFolga(r.dados) && (r.dados.empresas || []).includes(empId) && r.dados.data < h && (!r.dados.status || r.dados.status === 'Prevista'))
    .forEach(r => add('visita', r, `Visita de ${fmtD(r.dados.data)} sem confirmação`, r.dados.tecnico, nomeUsr(r.dados.tecnico), { desde: r.dados.data }));
  const eT = empresa(empId) || {}, tR = eT.tecnicoResp || '', nR = tR ? nomeUsr(tR) : 'Sem técnica responsável';
  if (eT.contrato !== 'Suspenso') campPend(empId, 0).filter(x => x.s[2] === 'atr').forEach(x => add('campanha', x.r, `Campanha não registrada: ${x.r.dados.tema}`, tR, nR, { prazo: x.r.dados.fim, desde: x.r.dados.ini }));
  const nF = funAtr(empId); if (nF) { const i = funInfo(empId); add('funcionarios', funRegs(empId)[0], `Lista de funcionários há ${nF} dias sem atualização (última em ${fmtD(i.em)})`, tR, nR, { prazo: addDias(i.em, FUN_DIAS), desde: i.em }); }
  return out.sort(ordPend);
}
/* conteúdo do quadro "Pendências da equipe" na tela da empresa */
/* quem pediu: só existe quando a atividade foi passada por alguém (pendência, tarefa do PGR ou visita) */
const solicPend = x => ['pendencia', 'tarefa', 'visita', 'acao', 'campanha'].includes(x.tipo) ? nomeUsr(x.r.criadoPorId) : '—';
const prevPend = x => x.prazo || (x.tipo === 'visita' ? x.r.dados.data : x.tipo === 'rio' ? rioPlano(x.r.dados).filter(a => a.status !== 'Concluída' && a.termino).map(a => a.termino).sort()[0] || '' : '');
function listaPend(empId) {
  const ok = regsEmp('pendencia').filter(r => r.dados.status === 'Concluída' && r.dados.concluidaEm >= addDias(hoje(), -30)).sort((a, b) => b.dados.concluidaEm.localeCompare(a.dados.concluidaEm));   // concluídas nos últimos 30 dias
  const l = pendencias(empId), nova = perm().pend ? '<button class="sm" id="pNova">+ Registrar pendência</button>' : '', hist = regsEmp('pendencia').length ? '<button class="sm" id="pHist">Concluídas</button>' : '';
  return `<div class="plista">${nova || hist ? `<div class="cbtns">${nova}${hist}</div>` : ''}${l.length || ok.length ? `<table class="tpend"><thead><tr>${['Atividade', 'Solicitante', 'Executante', 'Data prevista', 'Data realizada', ''].map(t => `<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${l.map((x, i) => `<tr class="cl" data-pd="${i}"><td><b>${esc(x.txt)}</b>${x.r._pendente ? '<br><span class="hint">aguardando envio</span>' : ''}</td><td data-l="Solicitante">${esc(solicPend(x))}</td><td data-l="Executante">${esc(x.quem)}</td><td data-l="Data prevista" class="${x.atrasada ? 'atras' : ''}"><span>${fmtD(prevPend(x)) || '—'}${x.dest ? `<br><span class="tag s-nc">${x.atrasada ? 'Atrasada' : 'Parada ' + haDias(x.dias)}</span>` : ''}</span></td><td data-l="Data realizada">—</td><td>${(x.tipo === 'pendencia' && perm().pend) || (x.ac && (podeEditar(x.r) || minhaAcao(x.ac.a.responsavel))) ? `<button class="sm" data-pc="${i}">Concluir</button>` : (x.tipo === 'campanha' || x.tipo === 'funcionarios') && perm().lancar ? `<button class="sm" data-pc="${i}">Atualizar</button>` : ''}</td></tr>`).join('')}${ok.map(r => { const d = r.dados; return `<tr class="cl" data-pk="${esc(r.id)}"><td><b>${esc(d.texto)}</b></td><td data-l="Solicitante">${esc(nomeUsr(r.criadoPorId))}</td><td data-l="Executante">${esc(d.concluidaPor || nomeUsr(d.resp))}</td><td data-l="Data prevista">${fmtD(d.prazo) || '—'}</td><td data-l="Data realizada">${fmtD(d.concluidaEm)}</td><td><span class="tag s-ok">Concluída</span></td></tr>`; }).join('')}</tbody></table>` : '<p class="hint" style="margin:0;padding-bottom:12px">Nenhuma pendência neste cliente.</p>'}</div>`;
}
function ligaPend(volta) {
  const l = podePend() ? pendencias(S.empresaId) : [];
  $$('[data-pd]').forEach(b => b.onclick = () => { const x = l[+b.dataset.pd]; ({ inspecao: () => inspForm(x.r.id), auditoria: () => audForm(x.r.id), rio: () => rioForm(x.r.id), cipa: () => cipaProc(x.r.id), visita: () => abrirVisita(x.r), tarefa: () => tarVer(x.r.id), acao: () => acaoPend(x.ac, volta), campanha: () => campResolve(x.r, S.empresaId, volta), funcionarios: () => $('#bFun') ? $('#bFun').click() : indForm(hoje().slice(0, 7)), pendencia: () => pendForm(x.r, volta) })[x.tipo](); });
  $$('[data-pc]').forEach(b => b.onclick = ev => { ev.stopPropagation(); const x = l[+b.dataset.pc]; x.tipo === 'campanha' ? campResolve(x.r, S.empresaId, volta) : x.tipo === 'funcionarios' ? b.closest('tr').click() : x.ac ? acaoPend(x.ac, volta) : pendConclui(x.r, volta); });
  $$('[data-pk]').forEach(t => t.onclick = () => pendForm(S.registros.find(r => r.id === t.dataset.pk), volta));
  if ($('#pNova')) $('#pNova').onclick = () => pendForm(null, volta);
  if ($('#pHist')) $('#pHist').onclick = pendHist;
}
function pendForm(r, volta, pre) {
  const d = r ? r.dados : Object.assign({ texto: '', resp: S.user.id, prazo: '', status: 'Aberta' }, pre || {});
  const pp = perm().pend || (perm().tar && d.tarefa), dono = pp && (!r || isAdm() || r.criadoPorId === S.user.id || d.resp === S.user.id), dis = dono ? '' : 'disabled';
  dialogo(`<h3 style="margin-top:0">${r ? 'Pendência' : 'Registrar pendência'}</h3><p class="hint">${esc(nomeEmp(empresa(r ? r.empresa : S.empresaId)))}${r ? ` · aberta por ${esc(nomeUsr(r.criadoPorId))} em ${fmtD(d.aberta)}` : ''}</p>
   <div class="in2"><div class="f"><label>O que falta fazer? *</label><textarea id="pT" ${dis}>${esc(d.texto)}</textarea></div><div class="f"><label>Responsável na Romseg</label><select id="pR" ${dis}>${opRespPend(d.resp, !!d.tarefa)}</select></div><div class="f"><label>Está com alguém de fora? (opcional)</label><input id="pEx" value="${esc(d.externo)}" placeholder="Ex.: Maria, do RH do cliente" ${dis}></div><div class="f"><label>Prazo (opcional)</label><input type="date" id="pZ" value="${esc(d.prazo)}" ${dis}></div></div>
   ${d.status === 'Concluída' ? `<p><span class="tag s-ok">Concluída</span> por ${esc(d.concluidaPor || '—')} em ${fmtD(d.concluidaEm)}${d.solucao ? '<br>' + esc(d.solucao) : ''}</p>` : ''}
   <div class="dlgbar">${r && perm().excluir ? '<button class="dan" id="pX">Excluir</button><div style="flex:1"></div>' : ''}<button id="pF">Fechar</button>${dono && r && d.status === 'Concluída' ? '<button id="pA">Reabrir</button>' : ''}${dono && d.status !== 'Concluída' ? `<button ${r ? '' : 'class="pri"'} id="pS">Salvar</button>` : ''}${r && pp && d.status !== 'Concluída' ? '<button class="pri" id="pC">Concluir</button>' : ''}</div>`, fim => {
    const grava = async x => { await salvarRegistro('pendencia', r && r.id, x.prazo, x, S.empresaId); fim(); toast(navigator.onLine ? 'Pendência salva' : 'Salva no aparelho. Será enviada quando houver internet.'); volta(); };
    $('#pF').onclick = () => fim();
    if ($('#pS')) $('#pS').onclick = () => { const t = $('#pT').value.trim(); if (!t) return toast('Escreva o que falta fazer.'); grava(Object.assign({ aberta: hoje() }, d, { texto: t, resp: $('#pR').value, externo: $('#pEx').value.trim(), prazo: $('#pZ').value })); };
    if ($('#pA')) $('#pA').onclick = () => grava(Object.assign({}, d, { status: 'Aberta', concluidaPor: '', concluidaPorId: '', concluidaEm: '', solucao: '' }));
    if ($('#pC')) $('#pC').onclick = () => { fim(); pendConclui(r, volta); };
    if ($('#pX')) $('#pX').onclick = async () => { fim(); if (!(await confirma('Excluir esta pendência?', 'Excluir'))) return; await excluirRegistro(r); toast('Pendência excluída'); volta(); };
  });
}
function pendConclui(r, volta) {
  dialogo(`<h3 style="margin-top:0">Concluir pendência</h3><p>${esc(r.dados.texto)}</p><div class="f"><label>O que foi feito? (opcional)</label><textarea id="pO"></textarea></div><p class="hint">Fica registrado que ${esc(S.user.nome)} concluiu em ${fmtD(hoje())}.</p>
   <div class="dlgbar"><button id="pF">Cancelar</button><button class="pri" id="pK">Concluir</button></div>`, fim => {
    $('#pF').onclick = () => fim();
    $('#pK').onclick = async () => { await salvarRegistro('pendencia', r.id, r.data, Object.assign({}, r.dados, { status: 'Concluída', concluidaPor: S.user.nome, concluidaPorId: S.user.id, concluidaEm: hoje(), solucao: $('#pO').value.trim() })); fim(); toast('Pendência concluída'); volta(); };
  });
}
function pendHist() {
  VIEW = pendHist;
  const l = regsEmp('pendencia').filter(r => r.dados.status === 'Concluída').sort((a, b) => (b.dados.concluidaEm || '').localeCompare(a.dados.concluidaEm || ''));
  $('#view').innerHTML = topo('Pendências concluídas') + (l.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Pendência</th><th class="hide-m">Aberta</th><th>Concluída</th></tr></thead><tbody>${l.map(r => { const d = r.dados; return `<tr class="cl" data-id="${esc(r.id)}"><td><b>${esc(d.texto)}</b>${d.solucao ? `<br><span class="hint">${esc(d.solucao)}</span>` : ''}</td><td class="hide-m">${fmtD(d.aberta)}<br><span class="hint">${esc(nomeUsr(r.criadoPorId))}</span></td><td>${fmtD(d.concluidaEm)}<br><span class="hint">${esc(d.concluidaPor)}</span></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty">Nenhuma pendência concluída.</div>');
  ligaVolta(); $$('tr[data-id]').forEach(t => t.onclick = () => pendForm(S.registros.find(x => x.id === t.dataset.id), pendHist)); window.scrollTo(0, 0);
}

/* ===================== CONTROLE INTERNO DA ROMSEG =====================
   Validades da própria Romseg: ASO da equipe, calibração de equipamentos, contratos e treinamentos.
   Só administrador e secretária recebem e enxergam. Do ASO ficam só o tipo e as datas, nada do resultado. */
const INT_TIPOS = {
  aso: { um: 'ASO', varios: 'ASOs', nome: 'Colaborador', det: 'Tipo de exame', ops: ['Admissional', 'Periódico', 'Retorno ao trabalho', 'Mudança de riscos ocupacionais', 'Demissional'], data: 'Data do exame', meses: 12 },
  equip: { um: 'Equipamento de medição', varios: 'Equipamentos', nome: 'Equipamento (marca e modelo)', det: 'Medição', ops: ['Calor (IBUTG)', 'Ruído – dosímetro', 'Ruído – decibelímetro', 'Ruído – calibrador acústico', 'Iluminância (lux)', 'Outro'], ref: 'Nº de série', ref2: 'Nº do certificado de calibração', data: 'Data da calibração', meses: 12 },
  contrato: { um: 'Contrato', varios: 'Contratos', nome: 'Contratante / contratado', det: 'Objeto do contrato', ref: 'Nº do contrato', data: 'Início da vigência', meses: 12, emp: 1 },
  treino: { um: 'Treinamento', varios: 'Treinamentos', nome: 'Colaborador', det: 'Treinamento', sug: ['NR-05 CIPA', 'NR-06 EPI', 'NR-10 Segurança em eletricidade', 'NR-20 Inflamáveis e combustíveis', 'NR-33 Espaço confinado', 'NR-35 Trabalho em altura', 'Brigada de incêndio', 'Primeiros socorros', 'Direção defensiva'], ref: 'Instituição / instrutor', data: 'Data do treinamento', meses: 24 }
};
const itensInternos = () => S.registros.filter(r => r.modulo === 'interno' && !r.excluido && INT_TIPOS[r.dados.tipo]).map(r => {
  const d = r.dados, dias = d.vencimento ? difDias(hoje(), d.vencimento) : null;
  return { r, d, dias, st: dias == null ? 'indet' : dias < 0 ? 'vencido' : dias <= DIAS_AVISO ? 'avencer' : 'ok' };
}).sort((a, b) => (a.d.vencimento || '9').localeCompare(b.d.vencimento || '9') || a.d.nome.localeCompare(b.d.nome, 'pt-BR'));
let INTA = 'tudo', INTQ = '';
function interno() {
  if (!perm().interno) return mural();
  VIEW = interno; SUJO = false; menu('escudo'); $('#empTopo').textContent = 'Controle interno Romseg';
  const todos = itensInternos(), n = st => todos.filter(x => x.st === st).length, q = norm(INTQ).trim();
  const lista = todos.filter(x => (INTA === 'tudo' || x.d.tipo === INTA) && (!q || norm([x.d.nome, x.d.detalhe, x.d.ref, x.d.ref2, x.d.obs].join(' ')).includes(q)));
  const alerta = t => todos.filter(x => x.d.tipo === t && (x.st === 'vencido' || x.st === 'avencer')).length;
  $('#view').innerHTML = `<div class="cab"><div><small>Validades da própria Romseg</small><h1>Controle interno</h1></div><button class="pri" id="nI">+ ${INTA === 'tudo' ? 'Novo item' : 'Novo: ' + INT_TIPOS[INTA].um.toLowerCase().replace('aso', 'ASO')}</button></div>
   <div class="cards">${[['vencido', 'Vencidos', 1], ['avencer', `A vencer (${DIAS_AVISO} dias)`, 1], ['ok', 'Em dia'], ['indet', 'Sem vencimento']].map(([k, l, a]) => `<div class="card ${a && n(k) ? 'alert' : ''}"><b>${n(k)}</b><span>${l}</span></div>`).join('')}</div>
   <div class="abas">${[['tudo', 'Tudo'], ...Object.entries(INT_TIPOS).map(([k, t]) => [k, t.varios])].map(([k, l]) => `<button class="${INTA === k ? 'on' : ''}" data-ti="${k}">${l}${k !== 'tudo' && alerta(k) ? ` <span class="nab">${alerta(k)}</span>` : ''}</button>`).join('')}</div>
   <div class="toolbar"><input id="q" placeholder="Buscar por nome, treinamento, nº de série…" value="${esc(INTQ)}"></div>
   ${lista.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Item</th><th class="hide-m">Detalhe</th><th class="hide-m">Data</th><th>Vencimento</th><th>Situação</th></tr></thead><tbody>${lista.map(x => `<tr class="cl" data-id="${esc(x.r.id)}"><td><b>${esc(x.d.nome)}</b><br><span class="hint">${INTA === 'tudo' ? esc(INT_TIPOS[x.d.tipo].um) : esc(x.d.ref)}</span>${x.r._pendente ? ' <em class="i i-relogio" title="Ainda não enviado"></em>' : ''}</td><td class="hide-m">${esc(x.d.detalhe)}</td><td class="hide-m" style="white-space:nowrap">${fmtD(x.d.data)}</td><td style="white-space:nowrap">${fmtD(x.d.vencimento) || '—'}</td><td>${x.st === 'indet' ? '<span class="tag s-na">Sem vencimento</span>' : tagVal(x)}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${todos.length ? 'Nenhum item neste filtro.' : 'Nada cadastrado ainda. Comece pelos ASOs da equipe ou pelos equipamentos de medição.'}</div>`}`;
  $$('[data-ti]').forEach(b => b.onclick = () => { INTA = b.dataset.ti; interno(); });
  $('#q').oninput = e => { INTQ = e.target.value; const p = e.target.selectionStart; interno(); $('#q').focus(); $('#q').setSelectionRange(p, p); };
  $$('tr[data-id]').forEach(t => t.onclick = () => internoForm(t.dataset.id));
  $('#nI').onclick = () => { if (INTA !== 'tudo') return internoForm(null, INTA);
    dialogo(`<h3 style="margin-top:0">O que você quer cadastrar?</h3><div class="tiles">${Object.entries(INT_TIPOS).map(([k, t]) => `<button class="tile" data-nt="${k}"><div class="ic"><em class="i i-${{ aso: 'user', equip: 'graf', contrato: 'doc', treino: 'cap' }[k]}"></em></div><div><b>${t.um}</b></div>${SETA}</button>`).join('')}</div><div class="dlgbar"><button id="xF">Cancelar</button></div>`, fim => {
      $('#xF').onclick = () => fim(); $$('[data-nt]').forEach(b => b.onclick = () => { fim(); internoForm(null, b.dataset.nt); }); }); };
  window.scrollTo(0, 0);
}
function internoForm(id, tipo, volta) {
  const r = id ? S.registros.find(x => x.id === id) : null; if (id && !r) return interno();
  VIEW = null; SUJO = false; menu('escudo');
  const d = r ? JSON.parse(JSON.stringify(r.dados)) : { tipo, nome: '', detalhe: '', ref: '', ref2: '', data: '', vencimento: '', obs: '', historico: [] }, t = INT_TIPOS[d.tipo];
  let meses = d.meses || t.meses, renova = false; volta = volta || interno;
  const cp = (k, rot, cls, extra = '') => `<div class="f ${cls}"><label for="n_${k}">${rot}</label><input id="n_${k}" data-k="${k}" value="${esc(d[k])}" ${extra}></div>`;
  $('#view').innerHTML = topo(r ? d.nome : 'Novo: ' + t.um) + `<div id="ntF"><div class="sec"><h2>${t.um}</h2><div class="in">
    ${cp('nome', t.nome + ' *', 'c6', d.tipo === 'aso' || d.tipo === 'treino' ? 'list="lsN" autocomplete="off"' : 'autocomplete="off"')}
    ${t.ops ? `<div class="f c6"><label for="n_detalhe">${t.det} *</label><select id="n_detalhe" data-k="detalhe"><option value="">Escolha</option>${t.ops.map(o => `<option ${d.detalhe === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>` : cp('detalhe', t.det + ' *', 'c6', t.sug ? 'list="lsT" autocomplete="off"' : '')}
    <datalist id="lsN">${[...new Set(S.usuarios.filter(u => u.perfil !== 'Cliente' && u.ativo === 'Sim').map(u => u.nome).concat(itensInternos().filter(x => x.d.tipo === 'aso' || x.d.tipo === 'treino').map(x => x.d.nome)))].map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <datalist id="lsT">${(t.sug || []).map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    ${t.ref ? cp('ref', t.ref, 'c6') : ''}${t.ref2 ? cp('ref2', t.ref2, 'c6') : ''}
    ${cp('data', t.data + ' *', 'c4', 'type="date"')}
    <div class="f c4"><label for="nM">Validade (meses)</label><input id="nM" inputmode="numeric" value="${d.semVenc ? '' : meses}"></div>
    ${cp('vencimento', 'Vencimento', 'c4', 'type="date"')}
    <div class="c12 hint">O vencimento é calculado pela data e pelos meses, e você pode corrigir. Deixe em branco se não vence.</div>
    <div class="f c12"><label for="n_obs">Observações</label><textarea id="n_obs" data-k="obs" rows="2">${esc(d.obs)}</textarea></div>
    ${d.tipo === 'aso' ? '<div class="c12 hint">Registre só as datas. Não escreva aqui resultado de exame nem informação de saúde.</div>' : ''}</div></div>
   ${(d.historico || []).length ? `<div class="sec"><h2>Anteriores</h2><table class="list"><tbody>${d.historico.slice().reverse().map(x => `<tr><td>${fmtD(x.data)}${x.ref2 ? ' · ' + esc(x.ref2) : ''}</td><td>venceu em ${fmtD(x.vencimento) || '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
   <div class="formbar">${r ? '<button class="dan" id="nD">Excluir</button><div style="flex:1"></div><button id="nR">Renovar</button>' : '<div style="flex:1"></div>'}<button id="nV">Voltar</button><button class="pri" id="nS">Salvar</button></div></div>`;
  const calc = () => { const m = $('#nM').value.trim(), dt = $('#n_data').value; if (/^\d{1,3}$/.test(m) && +m && dt) { $('#n_vencimento').value = addMeses(dt, +m); } else if (!m) $('#n_vencimento').value = ''; };
  $$('#ntF [data-k]').forEach(el => el.addEventListener('input', () => { SUJO = true; }));
  $('#n_data').addEventListener('change', calc); $('#nM').oninput = () => { SUJO = true; calc(); };
  ligaVolta(volta); $('#nV').onclick = () => sairTela(volta);
  if ($('#nR')) $('#nR').onclick = () => { renova = true; SUJO = true; $('#n_data').value = hoje(); if ($('#n_ref2')) $('#n_ref2').value = ''; if (!$('#nM').value) $('#nM').value = meses; calc(); $('#nR').disabled = true; $('#n_data').focus(); toast('Informe a nova data e salve. A anterior vai para o histórico.', 5000); };
  if ($('#nD')) $('#nD').onclick = async () => { if (!(await confirma(`Excluir "${d.nome}" do controle interno?`, 'Excluir'))) return; await excluirRegistro(r); SUJO = false; toast('Excluído'); volta(); };
  $('#nS').onclick = async () => {
    const n = Object.assign({}, d); $$('#ntF [data-k]').forEach(el => { n[el.dataset.k] = el.value.trim(); });
    if (!n.nome) return toast('Preencha: ' + t.nome + '.'); if (!n.detalhe) return toast('Preencha: ' + t.det + '.'); if (!n.data) return toast('Preencha: ' + t.data + '.');
    if (n.vencimento && n.vencimento < n.data) return toast('O vencimento não pode ser antes da data.');
    const m = $('#nM').value.trim(); if (m && !/^[1-9]\d{0,2}$/.test(m)) return toast('Validade: informe o número de meses.');
    n.meses = +m || ''; n.semVenc = !n.vencimento;
    if (renova) n.historico = (d.historico || []).concat([{ data: d.data, vencimento: d.vencimento, ref2: d.ref2 || '' }]).slice(-20);
    await salvarRegistro('interno', r && r.id, n.vencimento || '', n, '*'); SUJO = false;
    toast(navigator.onLine ? 'Salvo' : 'Salvo no aparelho. Será enviado quando houver internet.', 4000); volta();
  };
  window.scrollTo(0, 0);
}

/* ===================== CRONOGRAMA SEMANAL ===================== */
const ATIVIDADES = ['DDS', 'Treinamento', 'Check list inspeção semestral', 'Check list mensal posto', 'Levantamento/atualização de PGR', 'GRO', 'Medições', 'Auditoria',
  'Eleição CIPA', 'Investigação de acidente', 'Reunião com o cliente', 'Acompanhamento de Plano de Ação'].sort((a, b) => a.localeCompare(b, 'pt-BR')).concat('Outros');   // em ordem alfabética, com Outros no fim
const TURNOS = ['Manhã', 'Tarde', 'Dia todo'];
const CORES = ['#c62828', '#2e9d3a', '#c79a00', '#1d4f91', '#7b3fa0', '#00838f'];
const SEMANA = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];
const segunda = iso => { const [y, m, d] = iso.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d)), w = (t.getUTCDay() + 6) % 7; return addDias(iso, -w); };
/* Ordem e cor das técnicas no cronograma (pelo primeiro nome); as demais vêm depois, em ordem alfabética */
const ORDEM_TEC = [['manoela', '#9a4560'], ['barbara', '#2a7459'], ['danielle', '#94631c']];
const CORES_EXTRA = ['#3a6388', '#6d5590', '#2c7078', '#6f5b48'];
const posTec = u => { const p = norm(u.nome).split(' ')[0], i = ORDEM_TEC.findIndex(([n]) => n === p); return i < 0 ? 99 : i; };
const tecnicos = () => S.usuarios.filter(u => u.perfil === 'Técnico' && u.ativo === 'Sim').sort((a, b) => posTec(a) - posTec(b) || a.nome.localeCompare(b.nome, 'pt-BR'));
const corTec = id => {
  const lista = tecnicos(), u = lista.find(x => x.id === id); if (!u) return '#5d6b66';
  const p = posTec(u); if (p < 99) return ORDEM_TEC[p][1];
  return CORES_EXTRA[lista.filter(x => posTec(x) === 99).indexOf(u) % CORES_EXTRA.length];
};
/* versão clara da cor da técnica, para o fundo */
const claro = (hex, p = .88) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - p) + 255 * p).toString(16).padStart(2, '0')).join('');
const corVar = id => { const c = corTec(id); return `--c:${c};--t:${claro(c)}`; };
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
/* semana que o cronograma e o mural abrem: a atual; no sábado e no domingo, já a que vai começar */
const semanaV = () => { const h = hoje(), d = new Date(h + 'T12:00').getDay(); return d === 6 ? addDias(h, 2) : d === 0 ? addDias(h, 1) : segunda(h); };
let CW = '';
/* fotos e PDFs que a técnica junta ao confirmar a visita (dados.anexos); abrem com um toque em qualquer tela */
const anexosVis = (d, tira) => (d.anexos || []).map((a, i) => `<div class="tax"><button type="button" class="lnk" data-av="${esc(a.chave)}" data-an="${esc(a.nome)}"><em class="i i-${/pdf/.test(a.mime) ? 'doc' : 'imagem'}"></em> ${esc(a.nome)}</button>${tira ? `<button type="button" class="lnk dan" data-at="${i}" aria-label="Retirar ${esc(a.nome)}">✕</button>` : ''}</div>`).join('');
document.addEventListener('click', async e => { const b = e.target.closest && e.target.closest('[data-av]'); if (!b || !b.dataset.av) return; e.preventDefault(); e.stopPropagation();
  busy(true, 'Abrindo…'); let m; try { m = (await obterMidias([b.dataset.av]))[b.dataset.av]; } finally { busy(false); } if (!m) return toast('O arquivo só abre com internet.', 4000);
  const u = URL.createObjectURL(await (await fetch(m)).blob()), l = document.createElement('a'); l.href = u; l.download = b.dataset.an; l.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); });

function visitaBox(r, compacto) {
  const d = r.dados, aviso = !d.tecnico;
  if (ehFolga(d)) return `<div class="vis ${d.tipo === 'folga' ? 'folga' : 'escr'}" data-v="${esc(r.id)}"><b>${d.hora ? esc(d.hora) + ' · ' : ''}${rotSV(d)}${d.tipo !== 'folga' || d.turno === 'Dia todo' ? '' : ' (' + esc(d.turno.toLowerCase()) + ')'}</b>${d.obs ? `<small>${esc(d.obs)}</small>` : ''}${compacto ? '' : r._pendente ? '<i><em class="i i-relogio"></em></i>' : ''}</div>`;
  const ativ = d.status && d.status !== 'Prevista' && (d.realizadas || []).length ? d.realizadas : ativPrev(d);
  const sit = d.status && d.status !== 'Prevista' ? `<em class="st">${ST_ICONE[d.status] || ''}${d.status === 'Realizada em outra empresa' ? 'Foi em ' + esc(nomeEmp(empresa(d.empresaRealizada))) : esc(d.status)}</em>` : '';
  return `<div class="vis ${classeSt(d.status)}" data-v="${esc(r.id)}"><b>${!aviso && d.hora ? esc(d.hora) + ' · ' : ''}${esc(aviso ? (d.obs || d.local || '') : ondeVisita(d))}</b>${!aviso && (ativ.length || d.detalhe) ? `<span>${esc(ativ.concat(d.detalhe ? [d.detalhe] : []).join(' · '))}</span>` : ''}${!aviso && d.obs ? `<small>${esc(d.obs)}</small>` : ''}${sit}${(d.anexos || []).length ? `<small><em class="i i-clipe" style="width:14px;height:14px"></em> ${d.anexos.length} ${d.anexos.length === 1 ? 'arquivo' : 'arquivos'}</small>` : ''}${compacto ? '' : r._pendente ? '<i><em class="i i-relogio"></em></i>' : ''}</div>`;
}
/* Cronograma tem duas partes: a semana e o controle de visitas por empresa */
const abasCrono = qual => { const l = [['sem', 'Visita técnica', 1], ['serv', 'Serviços', 1], ['sol', 'Solicitações' + (solAbertas().length ? ` <span class="nab">${solAbertas().length}</span>` : ''), perm().sol], ['ctl', 'Controle de visitas', perm().agenda === true]].filter(x => x[2]);
  return l.length > 1 ? `<div class="abas">${l.map(([k, t]) => `<button class="${qual === k ? 'on' : ''}" data-aba="${k}">${t}</button>`).join('')}</div>` : ''; };
const ligaAbas = () => $$('[data-aba]').forEach(b => b.onclick = () => ({ sem: cronograma, serv: servicosMes, sol: solLista, ctl: controleVisitas })[b.dataset.aba]());
function cronograma() {
  if (ehTec()) return mural();
  VIEW = cronograma; SUJO = false; menu('cal'); $('#empTopo').textContent = 'Visita técnica';
  CW = CW || semanaV();
  const dias = SEMANA.map((n, i) => ({ n, iso: addDias(CW, i) })), fim = dias[4].iso;
  const sem = agenda().filter(r => r.dados.data >= CW && r.dados.data <= fim);
  const ids = tecnicos().map(u => u.id); sem.forEach(r => { if (r.dados.tecnico && !ids.includes(r.dados.tecnico)) ids.push(r.dados.tecnico); });
  const doDia = (iso, tec) => sem.filter(r => r.dados.data === iso && r.dados.tecnico === tec);
  const temDiaTodo = (iso, tec) => doDia(iso, tec).some(r => r.dados.turno === 'Dia todo');
  const cel = (iso, tec, turno) => doDia(iso, tec).filter(r => r.dados.turno === turno).map(r => visitaBox(r)).join('');
  // dia todo: manhã e tarde viram uma célula só; o que for de um turno só aparece junto, com o turno indicado
  const celDiaTodo = (iso, tec) => { const ord = { 'Dia todo': 0, 'Manhã': 1, 'Tarde': 2 };
    return doDia(iso, tec).sort((a, b) => ord[a.dados.turno] - ord[b.dados.turno]).map(r => (r.dados.turno === 'Dia todo' ? '<span class="tdt">dia todo</span>' : `<span class="tdt">${esc(r.dados.turno.toLowerCase())}</span>`) + visitaBox(r)).join(''); };
  const gere = perm().agenda === true;
  $('#view').innerHTML = topo('Cronograma de visita técnica') + abasCrono('sem') + `
   <div class="toolbar"><button id="wA" aria-label="Semana anterior"><em class="i i-volta"></em></button><b style="min-width:180px;text-align:center">${fmtD(CW)} a ${fmtD(fim)}</b><button id="wP" aria-label="Próxima semana"><em class="i i-vai"></em></button><button id="wH">Hoje</button>
    <div class="sp"></div>${gere ? '<button id="wC">Copiar semana anterior</button><button class="pri" id="wN">+ Visita / aviso</button>' : ''}<button id="wI"><em class="i i-print"></em> Imprimir semana</button></div>
   <div style="overflow:auto"><table class="crono"><colgroup><col style="width:96px"><col style="width:58px">${dias.map(() => '<col>').join('')}</colgroup><thead><tr><th colspan="2"></th>${dias.map(d => `<th class="${d.iso === hoje() ? 'hj' : ''}"><b>${d.n}</b>${fmtD(d.iso).slice(0, 5)}</th>`).join('')}</tr></thead><tbody>
    <tr class="av"><td colspan="2">Avisos</td>${dias.map(d => `<td data-d="${d.iso}" data-t="" data-tu="Aviso">${sem.filter(r => r.dados.data === d.iso && !r.dados.tecnico).map(r => visitaBox(r)).join('')}</td>`).join('')}</tr>
    ${ids.map(id => ['Manhã', 'Tarde'].map((tu, k) => `<tr style="${corVar(id)}">${k ? '' : `<td rowspan="2" class="tec">${esc(nomeUsr(id))}</td>`}<td class="tu">${tu}</td>
      ${dias.map(d => temDiaTodo(d.iso, id) ? (k ? '' : `<td rowspan="2" class="dt" data-d="${d.iso}" data-t="${esc(id)}" data-tu="Dia todo">${celDiaTodo(d.iso, id)}</td>`) : `<td data-d="${d.iso}" data-t="${esc(id)}" data-tu="${tu}">${cel(d.iso, id, tu)}</td>`).join('')}</tr>`).join('')).join('')}
   </tbody></table></div>
   ${ids.length ? '' : '<p class="hint">Nenhum usuário com perfil Técnico ativo. Cadastre ou aprove as técnicas em Usuários e perfis.</p>'}
   <p class="hint">${gere ? 'Toque num espaço vazio para lançar; toque numa visita para alterar.' : perm().agenda === 'ver' ? 'Só o administrador altera o cronograma. Para pedir uma visita, use Solicitações.' : 'Toque na sua visita para confirmar se foi realizada.'}</p>`;
  ligaVolta(mural); ligaAbas();
  $('#wA').onclick = () => { CW = addDias(CW, -7); cronograma(); }; $('#wP').onclick = () => { CW = addDias(CW, 7); cronograma(); };
  $('#wH').onclick = () => { CW = semanaV(); cronograma(); };
  if ($('#wN')) $('#wN').onclick = () => agendaForm(null, { data: hoje() >= CW && hoje() <= fim ? hoje() : CW, turno: 'Manhã', tecnico: '' });
  if ($('#wC')) $('#wC').onclick = copiarSemana;
  $('#wI').onclick = () => imprimir(cabRel('Cronograma de visita técnica', `${fmtD(CW)} a ${fmtD(fim)}`) + $('table.crono').outerHTML + '</div>');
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
  sincronizar(); toast('Semana copiada'); cronograma();
}
/* Toque numa visita: quem monta o cronograma edita; a técnica confirma a dela; os demais só veem */
function abrirVisita(r) {
  if (!r) return;
  if (perm().agenda === true) return agendaForm(r);
  if (r.dados.tecnico === S.user.id && !ehFolga(r.dados)) return confirmarVisita(r);
  verVisita(r);
}
function verVisita(r) {
  const d = r.dados;
  dialogo(`<h3 style="margin-top:0">${ehFolga(d) ? rotSV(d) : d.tecnico ? 'Visita' : 'Aviso'} – ${fmtD(d.data)}${d.tecnico ? ' · ' + esc(d.turno) : ''}</h3>
   ${ehFolga(d) ? `<p><b>${esc(nomeUsr(d.tecnico))}</b> – ${rotSV(d).toLowerCase()} (${esc(d.turno)}${d.hora ? ', ' + esc(d.hora) : ''})</p>` : d.tecnico ? `<p><b>${esc(nomeUsr(d.tecnico))}</b><br>${esc(ondeVisita(d))}</p><p class="hint">Previsto: ${esc(ativPrev(d).join(', ') || '—')}</p>` : ''}
   ${d.obs || d.local ? `<p>${esc(d.obs || d.local)}</p>` : ''}${resumoConf(d) ? `<p><b>${esc(resumoConf(d))}</b></p>` : ''}${anexosVis(d)}
   <div class="dlgbar"><button id="vF">Fechar</button></div>`, fim => { $('#vF').onclick = () => fim(); });
}
const chkAtiv = (nome, marcadas) => `<div class="opts">${ATIVIDADES.map(a => `<label><input type="checkbox" name="${nome}" value="${esc(a)}" ${(marcadas || []).includes(a) ? 'checked' : ''}>${esc(a)}</label>`).join('')}</div>`;

/* Programação (administrador e secretária) */
/* folga e atividade no escritório ocupam a técnica, mas não são visita: não têm empresa nem confirmação */
const SEM_VISITA = { folga: 'Folga', escritorio: 'Atividade no escritório' };
const ehFolga = d => !!(d && SEM_VISITA[d.tipo]), rotSV = d => SEM_VISITA[d.tipo];
function agendaForm(r, pre, sol, depois) {
  const d = r ? r.dados : Object.assign({ data: hoje(), turno: 'Manhã', tecnico: '', empresas: [], atividades: [], obs: '', status: 'Prevista' }, pre || {});
  const emps = (d.empresas || []).slice();
  const tipo0 = d.turno === 'Aviso' || (r && !d.tecnico) ? 'aviso' : ehFolga(d) ? d.tipo : 'visita';
  dialogo(`<h3 style="margin-top:0">${r ? { aviso: 'Aviso', visita: 'Visita programada', ...SEM_VISITA }[tipo0] : sol ? 'Alocar no cronograma' : 'Programar no cronograma'}</h3>
   ${sol ? `<div class="cdim" style="margin-bottom:12px"><b>${esc(sol.dados.tipo)}</b>${sol.dados.detalhe ? ' · ' + esc(sol.dados.detalhe) : ''}<br>Sugestão de ${esc(nomeUsr(sol.criadoPorId))}: <b>${fmtD(sol.dados.data)} às ${esc(sol.dados.hora)}</b><div id="aDia" style="margin-top:6px"></div></div>` : ''}
   <div class="in2">
    <div class="f"><label>Tipo</label><div class="opts">${[['visita', 'Visita'], ['escritorio', 'Atividade no escritório'], ['folga', 'Folga'], ['aviso', 'Aviso geral']].map(([v, l]) => `<label><input type="radio" name="aTp" value="${v}" ${tipo0 === v ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div class="f"><label>Data</label><input type="date" id="aD" value="${esc(d.data)}"></div>
    <div class="f" id="wTu"><label>Turno</label><select id="aT">${TURNOS.map(t => `<option ${d.turno === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="f" id="wHo"><label>Horário (opcional)</label><input type="time" id="aH" value="${esc(d.hora)}"></div>
    <div class="f" id="wTec"><label>Técnica</label><select id="aU">${tecnicos().concat(d.tecnico && !tecnicos().some(u => u.id === d.tecnico) ? [{ id: d.tecnico, nome: nomeUsr(d.tecnico) }] : []).map(u => `<option value="${esc(u.id)}" ${d.tecnico === u.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('') || '<option value="">(sem técnicas cadastradas)</option>'}</select></div>
    <div class="f" id="wEmp"><label>Empresa(s)</label><div id="chips"></div><input id="aQ" placeholder="Buscar empresa para incluir…" autocomplete="off"><div id="aRes"></div></div>
    <div class="f" id="wAt"><label>Atividades previstas</label>${chkAtiv('aAt', ativPrev(d))}</div>
    <div class="f"><label id="lObs">Observação</label><textarea id="aO" style="min-height:60px">${esc(d.obs || d.local || '')}</textarea></div>
    ${r && resumoConf(d) ? `<div class="aviso" style="margin:0"><b>Confirmação da técnica:</b> ${esc(resumoConf(d))}${anexosVis(d)}</div>` : ''}
   </div>
   <div class="dlgbar">${r ? '<button class="dan" id="aE">Excluir</button>' : ''}<div style="flex:1"></div><button id="aF">Fechar</button>${r && tipo0 === 'visita' ? '<button id="aC">Confirmar realização</button>' : ''}<button class="pri" id="aSv">Salvar</button></div>`, fim => {
    const chips = () => { $('#chips').innerHTML = emps.map((id, i) => `<span class="chip">${esc(nomeEmp(empresa(id)))} <a href="#" data-x="${i}">✕</a></span>`).join(''); $$('#chips [data-x]').forEach(a => a.onclick = e => { e.preventDefault(); emps.splice(+a.dataset.x, 1); chips(); }); };
    chips();
    buscaEmpresa('#aQ', '#aRes', id => { if (!emps.includes(id)) emps.push(id); chips(); });
    const tipo = () => ($('input[name=aTp]:checked') || {}).value || 'visita';
    const modo = () => {
      const t = tipo();
      $('#wTu').style.display = t === 'aviso' ? 'none' : ''; $('#wTec').style.display = t === 'aviso' ? 'none' : '';
      ['wEmp', 'wAt'].forEach(k => $('#' + k).style.display = t === 'visita' ? '' : 'none'); $('#wHo').style.display = t === 'visita' || t === 'escritorio' ? '' : 'none';
      $('#lObs').textContent = t === 'aviso' ? 'Aviso' : t === 'folga' ? 'Observação da folga' : t === 'escritorio' ? 'O que será feito (opcional)' : 'Observação';
    };
    $$('input[name=aTp]').forEach(x => x.onchange = modo); modo();
    if (sol) {   // mostra o que já existe no dia, para escolher a técnica e o turno
      const dia = () => { const l = agenda().filter(x => x.dados.data === $('#aD').value && x.dados.tecnico);
        $('#aDia').innerHTML = `Já programado em ${fmtD($('#aD').value)}: ` + (l.length ? l.map(x => `${esc(nomeUsr(x.dados.tecnico).split(' ')[0])} (${esc(x.dados.turno.toLowerCase())}${ehFolga(x.dados) ? ', ' + rotSV(x.dados).toLowerCase() : ''})`).join(' · ') : 'ninguém ainda'); };
      $('#aD').onchange = dia; dia(); $$('input[name=aTp]')[0].closest('.f').hidden = true;
    }
    $('#aF').onclick = () => fim();
    if ($('#aC')) $('#aC').onclick = () => { fim(); confirmarVisita(r); };
    if ($('#aE')) $('#aE').onclick = async () => { if (!(await confirma('Excluir esta programação?', 'Excluir'))) return; await excluirRegistro(r); toast('Excluído'); if (VIEW) VIEW(); };
    $('#aSv').onclick = async () => {
      const t = tipo(), obs = $('#aO').value.trim();
      const n = Object.assign({}, r ? r.dados : {}, { data: $('#aD').value, turno: t === 'aviso' ? 'Aviso' : $('#aT').value, tecnico: t === 'aviso' ? '' : $('#aU').value,
        empresas: t === 'visita' ? emps : [], atividades: t === 'visita' ? $$('input[name=aAt]:checked').map(x => x.value) : [], obs, hora: t === 'visita' || t === 'escritorio' ? $('#aH').value : '', local: '', detalhe: '', atividade: '',
        tipo: SEM_VISITA[t] ? t : '', status: t === 'visita' ? ((r && r.dados.status) || 'Prevista') : 'Prevista' });
      if (t !== 'visita') Object.assign(n, { realizadas: [], justificativa: '', empresaRealizada: '' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(n.data)) return toast('Informe a data.');
      if (t === 'aviso' && !obs) return toast('Escreva o aviso.');
      if (t !== 'aviso' && !n.tecnico) return toast('Escolha a técnica.');
      if (t === 'visita' && !n.empresas.length) return toast('Inclua a empresa.');
      if (sol) { const ch = compromissos([{ u: n.tecnico, n: nomeUsr(n.tecnico) }], faixaVis(n), alocSol(sol).map(x => x.id)); if (ch.length && !(await confirmaChoque(ch))) return; }
      const nv = await salvarRegistro('agenda', r && r.id, n.data, n, '*');
      if (sol) await salvarRegistro('solicitacao', sol.id, sol.dados.data, Object.assign({}, sol.dados, { status: 'Alocada', visita: nv.id, motivo: '' }));
      fim(); toast(sol ? 'Solicitação alocada em visita técnica' : 'Cronograma atualizado'); if (VIEW) VIEW(); if (depois) depois();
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
  const marcadas = (d.realizadas || []).length ? d.realizadas : ativPrev(d), jaConf = d.status && d.status !== 'Prevista';
  dialogo(`<h3 style="margin-top:0">Confirmar visita</h3>
   <p style="margin:0 0 4px"><b>${esc(ondeVisita(d))}</b></p>
   <p class="hint" style="margin:0 0 12px">${fmtD(d.data)} · ${esc(d.turno)}${ativPrev(d).length ? ' · Previsto: ' + esc(ativPrev(d).join(', ')) : ''}${d.obs ? '<br>' + esc(d.obs) : ''}</p>
   <div class="f"><label>A visita foi realizada?</label><div class="opts">
    <label><input type="radio" name="cR" value="sim" ${resp === 'sim' ? 'checked' : ''}>Sim, fui</label>
    <label><input type="radio" name="cR" value="nao" ${resp === 'nao' ? 'checked' : ''}>Não fui</label>
    <label><input type="radio" name="cR" value="outra" ${resp === 'outra' ? 'checked' : ''}>Fui em outra empresa</label></div></div>
   <div id="cOutra" class="f" style="margin-top:10px"><label>Empresa onde foi</label><div id="cEmp"></div><input id="cQ" placeholder="Buscar empresa…" autocomplete="off"><div id="cRes"></div></div>
   <div id="cAtiv" class="f" style="margin-top:10px"><label>Atividades realizadas</label>${chkAtiv('cA', marcadas)}</div>
   ${S.versaoServ >= 32 ? `<div id="cAnx" class="f" style="margin-top:14px"><label>Foto ou PDF da visita (opcional)</label><div id="cAl"></div><div class="cbtns" style="margin-top:6px"><label class="btn sm"><em class="i i-camera"></em> Tirar foto<input type="file" accept="image/*" capture="environment" data-ca hidden></label><label class="btn sm"><em class="i i-clipe"></em> Anexar imagem ou PDF<input type="file" accept="image/*,.pdf,application/pdf" multiple data-ca hidden></label></div></div>` : ''}
   <div id="cJust" class="f" style="margin-top:10px"><label>Justificativa *</label><textarea id="cJ" style="min-height:60px">${esc(d.justificativa)}</textarea></div>
   ${perm().pend ? `<div id="cPend" class="f" style="margin-top:14px"><label>Ficou algo pendente neste cliente?${jaConf ? '' : ' *'}</label><div class="opts"><label><input type="radio" name="cP" value="nao">Não</label><label><input type="radio" name="cP" value="sim">Sim</label></div>
     <div id="cPd" class="in2" style="margin-top:10px" hidden><div class="f"><label>O que falta fazer? (uma por linha) *</label><textarea id="pT" style="min-height:70px" placeholder="Ex.: medir o ruído do setor B"></textarea></div>
      <div class="f" id="pEb"><label>Empresa</label><select id="pE"></select></div><div class="f"><label>Responsável</label><select id="pR">${opRespPend(d.tecnico)}</select></div><div class="f"><label>Prazo (opcional)</label><input type="date" id="pZ"></div></div></div>` : ''}
   <div class="dlgbar">${d.status && d.status !== 'Prevista' ? '<button class="dan" id="cD">Desfazer confirmação</button>' : ''}<div style="flex:1"></div><button id="cF">Cancelar</button><button class="pri" id="cS">Confirmar</button></div>`, fim => {
    const anx = (d.anexos || []).slice(), mostraAnx = () => { if (!$('#cAl')) return; $('#cAl').innerHTML = anexosVis({ anexos: anx }, true); $$('#cAl [data-at]').forEach(b => b.onclick = () => { anx.splice(+b.dataset.at, 1); mostraAnx(); }); $$('#cAl [data-av=""]').forEach(b => b.disabled = true); }; mostraAnx();
    $$('[data-ca]').forEach(el => el.onchange = async () => { const fs = [...el.files]; el.value = '';
      for (const f of fs) { if (anx.length >= 10) { toast('São até 10 arquivos por visita.', 4000); break; } const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
        if (pdf && f.size > 10e6) { toast(`${f.name}: o PDF precisa ter até 10 MB.`, 5000); continue; } busy(true, 'Preparando arquivo…');
        try { const b64 = pdf ? await lerB64(f) : await prepararFoto(f); if (pdf && !b64.startsWith('JVBER')) throw Error(`${f.name} não é um PDF válido.`); anx.push({ chave: '', nome: pdf ? f.name.slice(0, 90) : `Foto ${anx.filter(x => !/pdf/.test(x.mime)).length + 1} - ${d.data}.jpg`, mime: pdf ? 'application/pdf' : 'image/jpeg', _b64: b64 }); } catch (e) { toast(e.message || 'Não foi possível ler o arquivo.', 5000); } finally { busy(false); } }
      mostraAnx(); });
    const empTxt = () => { $('#cEmp').innerHTML = outraEmp ? `<span class="chip">${esc(nomeEmp(empresa(outraEmp)))}</span>` : ''; };
    const empsPend = () => (resp === 'sim' ? d.empresas || [] : resp === 'outra' && outraEmp ? [outraEmp] : []).filter(empresa);
    const modo = () => {
      resp = ($('input[name=cR]:checked') || {}).value || '';
      $('#cOutra').style.display = resp === 'outra' ? '' : 'none';
      $('#cAtiv').style.display = resp === 'sim' || resp === 'outra' ? '' : 'none';
      $('#cJust').style.display = resp === 'nao' ? '' : 'none';
      if ($('#cPend')) {
        const es = empsPend(); $('#cPend').hidden = !es.length; $('#cPd').hidden = ($('input[name=cP]:checked') || {}).value !== 'sim';
        $('#pE').innerHTML = es.map(i => `<option value="${esc(i)}">${esc(nomeEmp(empresa(i)))}</option>`).join(''); $('#pEb').hidden = es.length < 2;
      }
    };
    $$('input[name=cR],input[name=cP]').forEach(x => x.onchange = modo); modo(); empTxt();
    buscaEmpresa('#cQ', '#cRes', id => { outraEmp = id; empTxt(); modo(); });
    $('#cF').onclick = () => fim();
    if ($('#cD')) $('#cD').onclick = async () => {
      const n = Object.assign({}, d, { status: 'Prevista', realizadas: [], justificativa: '', empresaRealizada: '', confirmadoPor: '', confirmadoEm: '' });
      await salvarRegistro('agenda', r.id, n.data, n, '*'); fim(); toast('Confirmação desfeita – a visita voltou para prevista'); if (VIEW) VIEW();
    };
    $('#cS').onclick = async () => {
      if (!resp) return toast('Responda se a visita foi realizada.');
      const ativ = $$('input[name=cA]:checked').map(x => x.value), just = $('#cJ').value.trim();
      if (resp === 'nao' && !just) return toast('Escreva a justificativa.');
      if (resp === 'outra' && !outraEmp) return toast('Escolha a empresa onde foi.');
      if (resp !== 'nao' && !ativ.length) return toast('Marque as atividades realizadas.');
      let novas = [];
      if ($('#cPend') && empsPend().length) {
        const q = ($('input[name=cP]:checked') || {}).value; if (!q && !jaConf) return toast('Responda se ficou algo pendente.');
        if (q === 'sim') { novas = $('#pT').value.split('\n').map(x => x.trim()).filter(Boolean); if (!novas.length) return toast('Escreva o que ficou pendente.'); }
      }
      const empAnx = resp === 'outra' ? outraEmp : (d.empresas || [])[0] || ''; $('#cS').disabled = true;
      const anexos = []; for (const a of anx) anexos.push(a._b64 ? { chave: await guardarMidia(a._b64, a.mime, 'visita:' + empAnx, a.nome), nome: a.nome, mime: a.mime, por: S.user.nome, em: hoje() } : a);
      const pd = novas.length ? { emp: $('#pE').value, resp: $('#pR').value, prazo: $('#pZ').value } : null;
      const n = Object.assign({}, d, {
        status: resp === 'sim' ? 'Realizada' : resp === 'nao' ? 'Não realizada' : 'Realizada em outra empresa',
        realizadas: resp === 'nao' ? [] : ativ, justificativa: resp === 'nao' ? just : '', empresaRealizada: resp === 'outra' ? outraEmp : '',
        confirmadoPor: S.user.nome, confirmadoEm: new Date().toISOString()
      }, anexos.length || d.anexos ? { anexos } : {});
      await salvarRegistro('agenda', r.id, n.data, n, '*');
      for (const t of novas) await salvarRegistro('pendencia', null, pd.prazo, { texto: t, resp: pd.resp, prazo: pd.prazo, status: 'Aberta', aberta: hoje(), visita: r.id }, pd.emp);
      fim(); toast(novas.length ? `Visita confirmada e ${novas.length} pendência(s) registrada(s)` : resp === 'sim' && tarefas().some(t => t.dados.status === 'Em andamento' && !(t.dados.etapas.visita || {}).fim && alocSol(solProc(t.id) || { dados: {} }).some(v => v.id === r.id)) ? 'Visita confirmada. A etapa da visita foi concluída no processo.' : 'Visita confirmada', 5000); if (VIEW) VIEW();
      // fez DDS na visita: abre o registro já com a data, a empresa e os arquivos da visita (uma vez só por visita)
      const eD = empsVis(resp, d, outraEmp); if (resp !== 'nao' && ativ.includes('DDS') && eD.length && perm().lancar && S.versaoServ >= 35 && !S.registros.some(x => x.modulo === 'dds' && !x.excluido && x.dados.visita === r.id))
        ddsForm(null, { visita: r.id, data: n.data > hoje() ? hoje() : n.data, emps: eD, anexos: anexos.map(a => Object.assign({ k: /pdf/.test(a.mime) ? 'lista' : 'foto' }, a)) });
    };
  });
}

/* ===================== CONTROLE DE VISITAS POR EMPRESA ===================== */
const PERIODOS = ['Diária', 'Semanal', 'Quinzenal', 'Mensal', 'Bimestral', 'Trimestral', 'Semestral', 'Anual', 'Sob demanda'];
const INTERVALO = { 'Diária': 1, 'Semanal': 7, 'Quinzenal': 15, 'Mensal': 31, 'Bimestral': 62, 'Trimestral': 92, 'Semestral': 183, 'Anual': 366 };
const TOLERA = { 'Diária': 2, 'Semanal': 3, 'Quinzenal': 5, 'Mensal': 7, 'Bimestral': 10, 'Trimestral': 15, 'Semestral': 20, 'Anual': 30 };
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
function diasUteis(ano, mes) { let n = 0; const ult = new Date(Date.UTC(ano, mes, 0)).getUTCDate(); for (let d = 1; d <= ult; d++) { const w = new Date(Date.UTC(ano, mes - 1, d)).getUTCDay(); if (w && w < 6) n++; } return n; }
function segundasMes(ano, mes) { let n = 0; const ult = new Date(Date.UTC(ano, mes, 0)).getUTCDate(); for (let d = 1; d <= ult; d++) if (new Date(Date.UTC(ano, mes - 1, d)).getUTCDay() === 1) n++; return n; }
function metaMes(per, ano, mes) {
  return per === 'Diária' ? diasUteis(ano, mes) : per === 'Semanal' ? segundasMes(ano, mes) : per === 'Quinzenal' ? 2 : per === 'Mensal' ? 1 : null;
}
/* Visitas de cada empresa a partir do cronograma: realizadas, previstas e não realizadas */
function visitasPorEmpresa() {
  const m = {};
  const add = (id, tipo, data, r) => { if (!id) return; (m[id] = m[id] || { real: [], prev: [], nao: [] })[tipo].push({ data, r }); };
  agenda().forEach(r => {
    const d = r.dados; if (!d.tecnico) return;
    if (d.status === 'Realizada') (d.empresas || []).forEach(id => add(id, 'real', d.data, r));
    else if (d.status === 'Realizada em outra empresa') { add(d.empresaRealizada, 'real', d.data, r); (d.empresas || []).forEach(id => add(id, 'nao', d.data, r)); }
    else if (d.status === 'Não realizada') (d.empresas || []).forEach(id => add(id, 'nao', d.data, r));
    else (d.empresas || []).forEach(id => add(id, 'prev', d.data, r));
  });
  // visitas antigas trazidas da planilha (aba GERAL)
  S.empresas.forEach(e => {
    if (!e.histVisitas) return;
    const ja = new Set(((m[e.id] || {}).real || []).map(x => x.data));
    String(e.histVisitas).split(',').filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x) && !ja.has(x)).forEach(x => add(e.id, 'real', x, null));
  });
  return m;
}
/* data em que as visitas passaram a ser contadas (definida ao limpar o histórico); vazio = conta tudo */
const inicioVis = () => { const v = String((S.cfg || {}).visitas_inicio || ''); if (!v || /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v.replace(/\(.*\)/, '')); return isNaN(d) ? '' : [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };   // a planilha pode devolver a data por extenso
function situacaoEmpresa(e, v) {
  const h = hoje(), per = e.periodicidade || '';
  const ult = v && v.real.length ? v.real.map(x => x.data).filter(x => x <= h).sort().pop() : '';
  const prox = v && v.prev.length ? v.prev.map(x => x.data).filter(x => x >= h).sort()[0] : '';
  let st = 'na', txt = '—';
  if (e.contrato === 'Suspenso') { st = 'sus'; txt = 'Suspenso'; }
  else if (INTERVALO[per]) {
    const ini = inicioVis(), lim0 = ini && addDias(ini, INTERVALO[per] + TOLERA[per]);
    if (!ult && ini && h < ini) { st = 'na'; txt = 'Começa em ' + fmtD(ini); }
    else if (!ult && ini && h <= lim0) { st = 'prev'; txt = 'Aguardando a 1ª visita'; }
    else if (!ult) { st = prox ? 'prev' : 'atr'; txt = prox ? 'Sem visita realizada' : 'Sem visita registrada'; }
    else {
      const lim = addDias(ult, INTERVALO[per] + TOLERA[per]), atraso = difDias(lim, h);
      if (atraso > 0 && !(prox && prox <= h)) { st = 'atr'; txt = `Atrasada há ${atraso} dia(s)`; } else { st = 'ok'; txt = 'Em dia'; }
    }
  } else if (per === 'Sob demanda') { st = 'na'; txt = 'Sob demanda'; }
  return { ult, prox, st, txt };
}
let CV = { ano: 0, de: '', ate: '', tec: '', per: '', q: '', sus: false };
/* meta de visitas num intervalo de datas (contando só até hoje) */
function metaPeriodo(per, de, ate) {
  if (de < inicioVis()) de = inicioVis();
  const fim = ate < hoje() ? ate : hoje(); if (fim < de) return 0;
  const dias = difDias(de, fim) + 1;
  if (per === 'Diária' || per === 'Semanal') { let n = 0; for (let d = de; d <= fim; d = addDias(d, 1)) { const w = new Date(d + 'T12:00Z').getUTCDay(); if (per === 'Diária' ? w > 0 && w < 6 : w === 1) n++; } return n; }
  if (per === 'Quinzenal') return Math.max(1, Math.round(dias / 15));
  if (per === 'Mensal') return Math.max(1, Math.round(dias / 30.4));
  return 0;
}
/* lista de meses 'AAAA-MM' entre dois meses (no máximo 36) */
function mesesEntre(de, ate) { const out = []; let [y, m] = de.split('-').map(Number); const [y2, m2] = ate.split('-').map(Number); while ((y < y2 || (y === y2 && m <= m2)) && out.length < 36) { out.push(y + '-' + String(m).padStart(2, '0')); if (++m > 12) { m = 1; y++; } } return out; }
const nomeMes = ym => MESES[+ym.slice(5) - 1] + '/' + ym.slice(2, 4);
const fimMes = ym => { const [y, m] = ym.split('-').map(Number); return ym + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0'); };
function controleVisitas() {
  if (perm().agenda !== true) return mural();
  menu('cal'); $('#empTopo').textContent = 'Controle de visitas';
  const servVelho = S.versaoServ && S.versaoServ < VERSAO_SERVIDOR;
  VIEW = controleVisitas;
  CV.ano = CV.ano || +hoje().slice(0, 4);
  if (!CV.de) { CV.de = hoje().slice(0, 4) + '-01-01'; CV.ate = hoje(); }
  if (CV.ate < CV.de) CV.ate = CV.de;
  const meses = mesesEntre(CV.ano + '-01', CV.ano + '-12');
  const vis = visitasPorEmpresa(), q = norm(CV.q), mesAtual = hoje().slice(0, 7);
  let lista = S.empresas.filter(e => e.periodicidade || vis[e.id]);
  lista = lista.filter(e => (CV.sus || e.contrato !== 'Suspenso') && (!CV.tec || e.tecnicoResp === CV.tec) && (!CV.per || e.periodicidade === CV.per) && (!q || norm(nomeEmp(e) + ' ' + (e.razao || '') + ' ' + (e.localVisita || '')).includes(q)));
  const linhas = lista.map(e => ({ e, v: vis[e.id], s: situacaoEmpresa(e, vis[e.id]) }))
    .sort((a, b) => ({ atr: 0, prev: 1, ok: 2, na: 3, sus: 4 }[a.s.st] - { atr: 0, prev: 1, ok: 2, na: 3, sus: 4 }[b.s.st]) || nomeEmp(a.e).localeCompare(nomeEmp(b.e), 'pt-BR'));
  const cel = (x, ym) => {
    const v = x.v || { real: [], prev: [], nao: [] };
    const r = v.real.filter(y => y.data.startsWith(ym)).length, p = v.prev.filter(y => y.data.startsWith(ym)).length, n = v.nao.filter(y => y.data.startsWith(ym)).length;
    const meta = x.e.contrato === 'Suspenso' || ym < inicioVis().slice(0, 7) ? null : metaMes(x.e.periodicidade, +ym.slice(0, 4), +ym.slice(5));
    let cls = '';
    if (ym < mesAtual && meta) cls = r >= meta ? 'ok' : r ? 'parc' : 'falta';
    else if (ym === mesAtual && meta) cls = r >= meta ? 'ok' : r + p >= meta ? 'and' : 'parc';
    else if (!meta && r) cls = 'ok';
    const t = (r || p || n || meta) ? `${r}${meta ? '/' + meta : ''}${p ? `<small>+${p} prev.</small>` : ''}${n ? `<small class="late">${n} não</small>` : ''}` : '';
    return `<td class="mc ${cls}">${t}</td>`;
  };
  // total no período (até o mês atual para a meta)
  const total = x => {
    const v = x.v || { real: [], prev: [], nao: [] }, dentro = y => y.data >= CV.de && y.data <= CV.ate;
    const r = v.real.filter(dentro).length, p = v.prev.filter(dentro).length;
    const meta = x.e.contrato === 'Suspenso' ? 0 : metaPeriodo(x.e.periodicidade, CV.de, CV.ate);
    const cls = meta ? (r >= meta ? 'ok' : r ? 'parc' : 'falta') : r ? 'ok' : '';
    return `<td class="mc tot ${cls}">${r}${meta ? '/' + meta : ''}${p ? `<small>+${p} prev.</small>` : ''}</td>`;
  };
  const tags = { atr: 's-nc', prev: 's-ab', ok: 's-ok', na: 's-na', sus: 's-na' };
  const nAtr = linhas.filter(x => x.s.st === 'atr').length;
  $('#view').innerHTML = topo('Controle de visitas') + abasCrono('ctl') + (servVelho ? `<div class="erro"><em class="i i-alerta"></em> O servidor está desatualizado e ainda não guarda periodicidade, técnica responsável e histórico. Atualize o Código.gs (Implantar › Nova versão) e importe a aba GERAL de novo.</div>` : '') + (!linhasComPer() && isAdm() ? `<div class="aviso">Nenhuma empresa tem periodicidade definida. Importe a <b>aba GERAL</b> em Administração › Importar planilha de visitas (botão "Periodicidades (aba GERAL)"), ou toque numa empresa para definir.</div>` : '') + `
   <div class="cards"><div class="card"><b>${linhas.filter(x => x.e.contrato !== 'Suspenso' && INTERVALO[x.e.periodicidade]).length}</b><span>Com visita periódica</span></div>
    <div class="card ${nAtr ? 'alert' : ''}"><b>${nAtr}</b><span>Atrasadas</span></div><div class="card"><b>${linhas.filter(x => x.s.st === 'ok').length}</b><span>Em dia</span></div></div>
   <div class="toolbar">
    <label class="hint">Ano (meses)</label><select id="cA" style="max-width:110px">${[CV.ano - 1, CV.ano, CV.ano + 1].map(a => `<option ${a === CV.ano ? 'selected' : ''}>${a}</option>`).join('')}</select>
    <label class="hint" style="margin-left:10px">Período de</label><input type="date" id="cDe" value="${CV.de}" style="max-width:170px"><label class="hint">até</label><input type="date" id="cAte" value="${CV.ate}" style="max-width:170px">
    <button class="sm" data-per="mes">Este mês</button><button class="sm" data-per="tri">Últimos 3 meses</button><button class="sm" data-per="ano">Este ano</button>
   </div><div class="toolbar">
    <select id="cT"><option value="">Todas as técnicas</option>${tecnicos().map(u => `<option value="${esc(u.id)}" ${CV.tec === u.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select>
    <select id="cP"><option value="">Todas as periodicidades</option>${PERIODOS.map(p => `<option ${CV.per === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
    <input id="cQ" placeholder="Buscar empresa…" value="${esc(CV.q)}">
    <label class="hint" style="display:flex;gap:4px;align-items:center;white-space:nowrap"><input type="checkbox" id="cS" style="width:auto" ${CV.sus ? 'checked' : ''}>mostrar suspensas</label>
    ${isAdm() ? '<button id="cAdd">+ Empresa no controle</button>' : ''}
    <button id="cPr"><em class="i i-print"></em> Imprimir quadro</button><button id="cRel"><em class="i i-doc"></em> Relatório de visitas</button>
   </div>
   ${linhas.length ? `<div style="overflow:auto"><table class="list ctl"><thead><tr><th>Empresa</th><th>Técnica</th><th>Periodic.</th><th>Última</th><th>Próxima</th><th>Situação</th><th class="mc">Total ${fmtD(CV.de).slice(0, 5)} a ${fmtD(CV.ate).slice(0, 5)}</th>${meses.map(ym => `<th class="mc">${nomeMes(ym)}</th>`).join('')}</tr></thead><tbody>
    ${linhas.map(x => `<tr class="cl" data-id="${esc(x.e.id)}"><td><b>${esc(nomeEmp(x.e))}</b>${x.e.localVisita ? `<br><span class="hint">${esc(x.e.localVisita)}</span>` : ''}</td><td>${esc(x.e.tecnicoResp ? nomeUsr(x.e.tecnicoResp).split(' ')[0] : '—')}</td>
     <td>${esc(x.e.periodicidade || '—')}</td><td style="white-space:nowrap">${fmtD(x.s.ult) || '—'}</td><td style="white-space:nowrap">${fmtD(x.s.prox) || '—'}</td><td><span class="tag ${tags[x.s.st]}">${esc(x.s.txt)}</span></td>
     ${total(x)}${meses.map(ym => cel(x, ym)).join('')}</tr>`).join('')}
   </tbody></table></div>
   <p class="hint">"Total" soma as visitas realizadas no período escolhido e compara com a meta do período (contada até hoje). Cada mês mostra visitas realizadas / meta da periodicidade (diária = dias úteis, semanal = nº de segundas, quinzenal = 2, mensal = 1). Verde: meta cumprida · amarelo: parcial · vermelho: sem visita. As visitas vêm do cronograma confirmado pelas técnicas.</p>`
    : `<div class="empty">Nenhuma empresa no controle de visitas.${isAdm() ? '<br><br>Defina a periodicidade das empresas (botão acima) ou importe a aba GERAL em Administração › Importar planilha de visitas.' : ''}</div>`}`;
  ligaVolta(mural); ligaAbas();
  $('#cDe').onchange = e => { if (e.target.value) { CV.de = e.target.value; controleVisitas(); } };
  $('#cAte').onchange = e => { if (e.target.value) { CV.ate = e.target.value; controleVisitas(); } };
  $('#cA').onchange = e => { CV.ano = +e.target.value; controleVisitas(); };
  $$('[data-per]').forEach(b => b.onclick = () => {
    const h = hoje();
    if (b.dataset.per === 'mes') { CV.de = h.slice(0, 8) + '01'; CV.ate = h; }
    else if (b.dataset.per === 'tri') { CV.de = addMeses(h.slice(0, 8) + '01', -2); CV.ate = h; }
    else { CV.de = h.slice(0, 4) + '-01-01'; CV.ate = h; }
    controleVisitas();
  });
  $('#cT').onchange = e => { CV.tec = e.target.value; controleVisitas(); };
  $('#cP').onchange = e => { CV.per = e.target.value; controleVisitas(); };
  $('#cS').onchange = e => { CV.sus = e.target.checked; controleVisitas(); };
  $('#cQ').oninput = e => { CV.q = e.target.value; const p = e.target.selectionStart; controleVisitas(); $('#cQ').focus(); $('#cQ').setSelectionRange(p, p); };
  if ($('#cAdd')) $('#cAdd').onclick = () => dialogo(`<h3 style="margin-top:0">Incluir empresa no controle</h3><input id="xQ" placeholder="Buscar empresa…" autocomplete="off"><div id="xR"></div><div class="dlgbar"><button id="xF">Fechar</button></div>`, fim => {
    $('#xF').onclick = () => fim(); buscaEmpresa('#xQ', '#xR', id => { fim(); contratoForm(empresa(id)); });
  });
  $$('tr[data-id]').forEach(tr => tr.onclick = () => contratoForm(empresa(tr.dataset.id)));
  const filtrosTxt = () => [`Período ${fmtD(CV.de)} a ${fmtD(CV.ate)}`, CV.tec ? 'Técnica: ' + nomeUsr(CV.tec) : 'Todas as técnicas', CV.per ? 'Periodicidade: ' + CV.per : '', CV.q ? 'Busca: ' + CV.q : '', CV.sus ? 'incluindo suspensas' : ''].filter(Boolean).join(' · ');
  $('#cPr').onclick = () => { const t = $('table.ctl'); if (!t) return toast('Nada para imprimir.'); imprimir(cabRel('Controle de visitas por empresa', filtrosTxt()) + t.outerHTML + '</div>'); };
  $('#cRel').onclick = () => relatorioVisitas(linhas.map(x => x.e), filtrosTxt());
  window.scrollTo(0, 0);
}
const cabRel = (titulo, sub) => `<style>@page{size:A4 landscape;margin:8mm}</style><div class="rel"><div style="display:flex;align-items:center;gap:14px;margin-bottom:8px"><img src="img/logo-doc.png" style="height:32px"><div><h2 style="color:#245b43;margin:0">${esc(titulo)}</h2><div style="font-size:9pt;color:#444">${esc(sub)} · emitido em ${new Date().toLocaleString('pt-BR')}</div></div></div>`;
/* Quadro de visitas na tela da empresa */
function quadroVisitas(e) {
  const v = visitasPorEmpresa()[e.id] || { real: [], prev: [], nao: [] }, s = situacaoEmpresa(e, v), h = hoje();
  if (!e.periodicidade && !v.real.length && !v.prev.length && !v.nao.length) return isAdm() ? `<div class="grp">Visitas</div><p class="hint">Nenhuma visita registrada para esta empresa. <a href="#" id="bCfgV">Definir periodicidade</a></p>` : '';
  const tags = { atr: 's-nc', prev: 's-ab', ok: 's-ok', na: 's-na', sus: 's-na' };
  const feitas = v.real.map(x => ['Realizada', x]).concat(v.nao.map(x => ['Não realizada', x])).filter(([, x]) => x.data <= h).sort((a, b) => b[1].data.localeCompare(a[1].data)).slice(0, 8);
  const prox = v.prev.filter(x => x.data >= h).sort((a, b) => a.data.localeCompare(b.data)).slice(0, 4);
  const lin = (st, x) => { const d = x.r ? x.r.dados : null;
    return `<tr ${x.r ? `class="cl" data-v="${esc(x.r.id)}"` : ''}><td style="white-space:nowrap">${fmtD(x.data)}</td><td>${d ? esc(d.turno) : ''}</td><td>${d ? esc(nomeUsr(d.tecnico).split(' ')[0]) : '<span class="hint">planilha</span>'}</td>
     <td>${d ? esc(((d.realizadas || []).length ? d.realizadas : ativPrev(d)).join(', ')) : ''}</td><td><span class="tag ${st === 'Realizada' ? 's-ok' : st === 'Prevista' ? 's-pe' : 's-nc'}">${esc(st)}</span>${d && d.justificativa ? `<br><span class="hint">${esc(d.justificativa)}</span>` : ''}</td></tr>`; };
  const ano = h.slice(0, 4), noAno = v.real.filter(x => x.data.startsWith(ano) && x.data <= h).length;
  return `<div class="grp">Visitas</div><details class="sec qvis" id="qVis"><summary>
    <span><span class="hint">Periodicidade:</span> <b>${esc(e.periodicidade || '—')}</b></span>
    <span><span class="hint">Última:</span> <b>${fmtD(s.ult) || '—'}</b></span><span><span class="hint">Próxima:</span> <b class="${s.st === 'atr' ? 'late' : ''}">${fmtD(s.prox) || '—'}</b></span>
    <span class="qvmais">Ver detalhes</span></summary>
   <div style="padding:0 14px 12px">
   <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
    <span><span class="hint">Técnica:</span> <b>${esc(e.tecnicoResp ? nomeUsr(e.tecnicoResp) : '—')}</b></span>
    <span><span class="hint">Realizadas em ${ano}:</span> <b>${noAno}</b></span><span class="tag ${tags[s.st]}">${esc(s.txt)}</span>
    <div style="flex:1"></div><button class="sm" id="bHistV"><em class="i i-doc"></em> Histórico completo</button>
   </div>
   ${prox.length || feitas.length ? `<div style="overflow:auto"><table class="list"><thead><tr><th>Data</th><th>Turno</th><th>Técnica</th><th>Atividades</th><th>Situação</th></tr></thead><tbody>
    ${prox.map(x => lin('Prevista', x)).join('')}${feitas.map(([st, x]) => lin(st, x)).join('')}</tbody></table></div>` : '<p class="hint">Sem visitas registradas.</p>'}
  </div></details>`;
}
/* Relatório de visitas (histórico) das empresas filtradas, num período */
/* emps: empresas já filtradas no controle, ou a da página da empresa. Sem emps (Administração): escolhe empresa e técnica aqui mesmo */
/* capacidade: dias úteis (sem sábado, domingo, feriado nacional e 2 de julho) × visitas por dia × técnicas. Dias que ainda não chegaram não contam */
const VIS_DIA = 2;
const uteisEntre = (de, ate) => { let n = 0; for (let d = de; d <= ate; d = addDias(d, 1)) if (diaUtil(d, 'BA') === d) n++; return n; };
/* folgas do cronograma em dias úteis do período, por técnica: dia todo vale 1, um turno vale meio. Atividade no escritório não é folga */
const folgasTec = (de, ate) => { const m = {}, r = {}; agenda().forEach(x => { const d = x.dados; if (d.tipo !== 'folga' || !d.tecnico || d.data < de || d.data > ate || diaUtil(d.data, 'BA') !== d.data) return; const s = m[d.tecnico + '|' + d.data] = m[d.tecnico + '|' + d.data] || new Set(); (d.turno === 'Manhã' || d.turno === 'Tarde' ? [d.turno] : ['Manhã', 'Tarde']).forEach(t => s.add(t)); });
  Object.keys(m).forEach(k => { const t = k.slice(0, k.lastIndexOf('|')); r[t] = (r[t] || 0) + m[k].size / 2; }); return r; };
function relatorioVisitas(emps, filtros) {
  const h = hoje(), livre = !emps, vis = visitasPorEmpresa(); let pd = `${h.slice(0, 7)}-01`, pa = h;
  if (!livre) { if (!CV.de) { CV.de = h.slice(0, 4) + '-01-01'; CV.ate = h; } pd = CV.de; pa = CV.ate; }
  // técnicas: as ativas e as que já saíram, mas têm visita lançada
  const at = tecnicos().map(u => u.id), tecs = at.concat([...new Set(agenda().map(r => r.dados.tecnico).filter(t => t && !at.includes(t)))]);
  dialogo(`<h3 style="margin-top:0">Relatório de visitas</h3>${livre ? '' : `<p class="hint">${emps.length === 1 ? esc(nomeEmp(emps[0])) : `${emps.length} empresas, conforme os filtros do controle (${esc(filtros)}).`}</p>`}
   <div class="in2">${livre ? `<div class="f"><label for="rE">Empresa</label><select id="rE"><option value="">Todas</option>${S.empresas.map(e => `<option value="${esc(e.id)}">${esc(nomeEmp(e))}</option>`).join('')}</select></div>` : ''}
   <div class="f"><label for="rT">Técnica</label><select id="rT"><option value="">Todas</option>${tecs.map(t => `<option value="${esc(t)}">${esc(nomeUsr(t))}</option>`).join('')}</select></div>
   <div class="f"><label for="rD">De</label><input type="date" id="rD" value="${pd}"></div><div class="f"><label for="rA">Até</label><input type="date" id="rA" value="${pa}"></div></div>
   <div class="f" style="margin-top:14px"><label>Incluir</label><div class="opts"><label><input type="checkbox" id="rR" checked>Realizadas</label><label><input type="checkbox" id="rN" checked>Não realizadas</label><label><input type="checkbox" id="rP">Previstas e sem confirmação</label></div></div>
   <p class="hint" id="rQ" style="margin-bottom:0"></p>
   <div class="dlgbar"><button id="rF">Fechar</button><button class="pri" id="rI"><em class="i i-doc"></em> Gerar PDF</button></div>`, fim => {
    const linhas = () => { const de = $('#rD').value, ate = $('#rA').value, t = $('#rT').value, es = livre ? S.empresas.filter(e => !$('#rE').value || e.id === $('#rE').value) : emps;
      if (!de || !ate) return []; const ks = [$('#rR').checked && 'real', $('#rN').checked && 'nao', $('#rP').checked && 'prev'].filter(Boolean);
      return es.flatMap(e => ks.flatMap(k => ((vis[e.id] || {})[k] || []).filter(x => x.data >= de && x.data <= ate && (!t || (x.r && x.r.dados.tecnico === t))).map(x => ({ e, k, data: x.data, d: x.r ? x.r.dados : null })))).sort((a, b) => a.data.localeCompare(b.data) || nomeEmp(a.e).localeCompare(nomeEmp(b.e), 'pt-BR')); };
    const conta = () => { const l = linhas(), n = k => l.filter(x => x.k === k).length; $('#rQ').textContent = !$('#rD').value || !$('#rA').value ? 'Informe o período.' : $('#rD').value > $('#rA').value ? 'A data inicial está depois da final.' : l.length ? [$('#rR').checked && `${n('real')} realizada(s)`, $('#rN').checked && `${n('nao')} não realizada(s)`, $('#rP').checked && `${n('prev')} prevista(s)`].filter(Boolean).join(', ') + '.' : 'Nenhuma visita com esses filtros.'; $('#rI').disabled = !l.length; };
    $$('#rE,#rT,#rD,#rA,#rR,#rN,#rP').forEach(x => x.onchange = conta); conta();
    $('#rF').onclick = () => fim();
    $('#rI').onclick = async () => {
      const l = linhas(); if (!l.length) return; const de = $('#rD').value, ate = $('#rA').value, t = $('#rT').value, inc = { real: $('#rR').checked, nao: $('#rN').checked, prev: $('#rP').checked }, um = livre ? empresa($('#rE').value) : emps.length === 1 ? emps[0] : null; fim();
      const n = k => l.filter(x => x.k === k).length, kpi = (v, tx, cor) => `<div class="rpK"><b style="color:${cor || RP.nav}">${v}</b><span>${tx}</span></div>`;
      const fez = x => !x.d ? '' : x.k === 'real' ? (x.d.realizadas || []).join(', ') : (p => p ? 'Previsto: ' + p : '')(ativPrev(x.d).join(', '));
      const sit = x => x.k === 'real' ? 'Realizada' + (x.d && x.d.status === 'Realizada em outra empresa' ? ` (no lugar de ${(x.d.empresas || []).map(i => nomeEmp(empresa(i))).join(', ')})` : '') : x.k === 'prev' ? (x.data < h ? 'Sem confirmação' : 'Prevista') : 'Não realizada';
      const mot = x => x.k !== 'nao' ? '' : x.d.status === 'Realizada em outra empresa' ? 'A técnica foi em ' + nomeEmp(empresa(x.d.empresaRealizada)) : x.d.justificativa || 'Motivo não informado';
      const tx = x => sit(x) + (mot(x) ? '. Motivo: ' + mot(x) : ''), quem = x => x.d ? nomeUsr(x.d.tecnico) : 'Histórico (planilha)', L = (s, c) => Math.ceil(String(s).length / c);
      // parte de cima, em números: por técnica, por mês, o que foi feito e empresas. Depois vem a lista visita a visita
      const soma = f => { const m = {}; l.forEach(x => f(x).forEach(k => { const o = m[k] = m[k] || { k, real: 0, nao: 0, prev: 0 }; o[x.k]++; })); return Object.values(m).sort((a, b) => b.real - a.real || b.nao - a.nao || a.k.localeCompare(b.k, 'pt-BR')); };
      const cor = { real: RP.ac, nao: RP.red, prev: '#9aa7b4' }, ks = ['real', 'nao', 'prev'].filter(k => inc[k]), leg = `<div class="rpLgd" style="margin-top:6px">${ks.map(k => `<i style="background:${cor[k]}"></i>${{ real: 'Realizadas', nao: 'Não realizadas', prev: 'Previstas e sem confirmação' }[k]}`).join('')}</div>`;
      const pTec = soma(x => [quem(x)]).map(o => Object.assign(o, { id: o.k !== 'Histórico (planilha)' })), mxT = Math.max(...pTec.map(o => o.real + o.nao + o.prev)), graf = [];
      // aproveitamento: só faz sentido com todas as empresas. Técnicas: as ativas e, no mês, quem já saiu mas fez visita
      const ger = livre && !um && inc.real, ateH = ate < h ? ate : h, meses = []; let tot = null;
      if (ger) { for (let m = de.slice(0, 7); m <= ateH.slice(0, 7); m = addMeses(m + '-01', 1).slice(0, 7)) { const i = m + '-01' < de ? de : m + '-01', fm = addDias(addMeses(m + '-01', 1), -1), f = fm < ateH ? fm : ateH, r = l.filter(x => x.k === 'real' && x.data.slice(0, 7) === m), ts = t ? [t] : [...new Set(at.concat(r.filter(x => x.d).map(x => x.d.tecnico)))], tc = ts.length, du = uteisEntre(i, f), fg = folgasTec(i, f), fol = ts.reduce((a, x) => a + (fg[x] || 0), 0); meses.push({ m, du, tc, fol, cap: (du * tc - fol) * VIS_DIA, real: r.length }); }
        const so = k => meses.reduce((a, x) => a + x[k], 0); tot = { du: so('du'), fol: so('fol'), cap: so('cap'), real: so('real') }; }
      const ap = (r, c) => c ? rpN(r / c * 100) + '%' : '–', fgT = ger ? folgasTec(de, ateH) : {}, capT = nome => (tot.du - (fgT[tecs.find(x => nomeUsr(x) === nome)] || 0)) * VIS_DIA, dF = v => rpN(v, v % 1 ? 1 : 0);
      if (ger) { const ult = meses.slice(-12); graf.push([70 + 28 * (ult.length + (ult.length > 1 ? 1 : 0)) + 56, `<div class="rpCard"><div class="rpCt">Total de visitas e aproveitamento, mês a mês</div><table class="rpTb"><tr><th>Mês</th><th>Dias úteis</th><th>Técnicas</th><th>Dias de folga</th><th>Visitas possíveis</th><th>Visitas feitas</th><th>Aproveitamento</th></tr>${ult.map(x => `<tr><td>${mesExt(x.m)}</td><td>${x.du}</td><td>${x.tc}</td><td>${dF(x.fol)}</td><td>${rpN(x.cap)}</td><td><b>${rpN(x.real)}</b></td><td><b style="color:${RP.ac}">${ap(x.real, x.cap)}</b></td></tr>`).join('')}${ult.length > 1 ? `<tr class="tt"><td>Total${meses.length > 12 ? ' do período' : ''}</td><td>${tot.du}</td><td></td><td>${dF(tot.fol)}</td><td>${rpN(tot.cap)}</td><td>${rpN(tot.real)}</td><td>${ap(tot.real, tot.cap)}</td></tr>` : ''}</table><p class="rpNt" style="margin:8px 0 0">Visitas possíveis = (dias úteis × técnicas − dias de folga) × ${VIS_DIA} visitas por dia. Não contam sábado, domingo, feriado nacional nem o 2 de julho.${ate >= h ? ` Conta até ${fmtD(ateH)}.` : ''} As folgas são as lançadas no cronograma.</p></div>`]); }
      const pcR = (r, nn) => inc.real && inc.nao && r + nn ? Math.round(r / (r + nn) * 100) + '%' : '';
      if (ger && !t) at.map(nomeUsr).filter(x => !pTec.some(o => o.k === x)).forEach(k => pTec.push({ k, id: 1, real: 0, nao: 0, prev: 0 }));   // técnica sem visita no período também aparece
      graf.push([64 + 34 * Math.min(14, pTec.length), `<div class="rpCard"><div class="rpCt">Visitas por técnica</div>${pTec.slice(0, 14).map(o => `<div style="display:flex;align-items:center;gap:10px;margin:7px 0;font-size:12.5px"><div style="width:150px;flex:none">${esc(o.k.length > 24 ? o.k.slice(0, 23) + '…' : o.k)}</div><div style="flex:1;display:flex">${ks.map(k => o[k] ? `<div style="width:${o[k] / mxT * 100}%;height:20px;background:${cor[k]};color:#fff;font-weight:700;font-size:11.5px;line-height:20px;text-align:center;overflow:hidden">${o[k] / mxT > .04 ? o[k] : ''}</div>` : '').join('')}</div><div style="width:150px;flex:none;color:#46554f"><b style="color:${RP.txt}">${o.real + o.nao + o.prev}</b> ${o.real + o.nao + o.prev === 1 ? 'visita' : 'visitas'}${ger && o.id ? ' · ' + ap(o.real, capT(o.k)) + ' aprov.' : pcR(o.real, o.nao) ? ' · ' + pcR(o.real, o.nao) + ' feitas' : ''}</div></div>`).join('')}${leg}</div>`]);
      const ms = []; for (let m = de.slice(0, 7); m <= ate.slice(0, 7) && ms.length < 14; m = addMeses(m + '-01', 1).slice(0, 7)) ms.push(m);
      if (ms.length > 1 && ms.length < 13) { const v = k => ms.map(m => l.filter(x => x.k === k && x.data.slice(0, 7) === m).length); graf.push([ger ? 258 : 298, `<div class="rpCard"><div class="rpCt">Visitas por mês</div>${rpGraf(683, ger ? 170 : 210, { cats: ms.map(m => RP_M[+m.slice(5) - 1] + (ms[0].slice(0, 4) !== ms[ms.length - 1].slice(0, 4) ? '/' + m.slice(2, 4) : '')), pilha: ks.map(k => ({ v: v(k), c: cor[k] })), min: 3, int: 1 })}${leg}</div>`]); }
      const topo8 = (f, vazio) => rpHbar(soma(f).filter(o => o.real).slice(0, 8).map(o => [o.k, o.real]), RP.ac, vazio), quad = [];
      if (inc.real) { quad.push(['O que foi feito', topo8(x => x.k === 'real' && x.d ? [...new Set(x.d.realizadas || [])] : [], 'Nenhuma atividade informada.')]); if (!um) quad.push(['Empresas mais visitadas', topo8(x => x.k === 'real' ? [nomeEmp(x.e)] : [], 'Nenhuma visita realizada.')]); }
      if (quad.length) { graf.push([58 + 23 * Math.max(...quad.map(q => (q[1].match(/rpHb/g) || []).length)), `<div class="rpRow">${quad.map(q => `<div class="rpCard" style="flex:1"><div class="rpCt">${q[0]}</div>${q[1]}</div>`).join('')}</div>`]); }
      const g = rpGrupos(l, x => 14 + 16 * Math.max(1, um ? 0 : L(nomeEmp(x.e), 19), L(quem(x), 14), L(fez(x), um ? 38 : 27), L(tx(x), um ? 34 : 24)), 780, 830), per = `Período de ${fmtD(de)} a ${fmtD(ate)}` + (t ? ' · técnica: ' + esc(nomeUsr(t)) : '') + (!livre && !um ? ' · ' + esc(filtros.replace(/^Período [^·]*· ?/, '')) : '');
      const pg = g.map((p, i) => ['Visitas, uma a uma', i ? 'Continuação' : per, `<table class="rpTb rpEs"><tr><th style="width:80px">Data</th>${um ? '' : '<th style="width:150px">Empresa</th>'}<th style="width:112px">Técnica</th><th>O que foi feito</th><th style="width:${um ? 235 : 175}px">Situação e motivo</th></tr>${p.map(x => `<tr><td>${fmtD(x.data)}</td>${um ? '' : `<td>${esc(nomeEmp(x.e))}</td>`}<td>${esc(quem(x))}</td><td>${esc(fez(x)) || '—'}</td><td><b style="color:${x.k === 'nao' ? RP.red : x.k === 'real' ? RP.ac : RP.mut}">${esc(sit(x))}</b>${mot(x) ? '<br>Motivo: ' + esc(mot(x)) : ''}</td></tr>`).join('')}</table>`]);
      graf.push([46, '<p class="rpNt">Visita a mais de uma empresa conta uma vez para cada empresa. Quando a técnica foi em outra empresa, a prevista entra como não realizada.</p>']); const pgG = rpGrupos(graf, x => x[0], 830, 925).map((p, i) => ['Relatório de visitas', i ? 'Indicadores (continuação)' : per, (i ? '' : `<div class="rpKp">${inc.real ? kpi(n('real'), 'Visitas feitas no total') : ''}${inc.nao ? kpi(n('nao'), 'Não realizadas', n('nao') ? RP.red : '') : ''}${inc.prev ? kpi(n('prev'), 'Previstas e sem confirmação') : ''}${tot ? kpi(ap(tot.real, tot.cap), 'Aproveitamento', RP.ac) : ''}${pcR(n('real'), n('nao')) ? kpi(pcR(n('real'), n('nao')), 'Das visitas foram realizadas') : ''}</div>`) + p.map(x => x[1]).join('')]); pg.unshift(...pgG);
      pdfRel(CSS_ESQ + rpFolhas(um || { fantasia: livre ? 'Todas as empresas' : `${emps.length} empresas`, razao: 'Romseg · Segurança e Saúde do Trabalho' }, 'Relatório de visitas', pg), `Relatorio_de_visitas_${de}_a_${ate}${um ? '_' + nomeEmp(um).replace(/[^\wÀ-ú]+/g, '_').slice(0, 30) : ''}.pdf`);
    };
  });
}
const linhasComPer = () => S.empresas.some(e => e.periodicidade);
/* Periodicidade, técnica responsável e situação do contrato de uma empresa (administrador) */
function contratoForm(e) {
  const vis = (visitasPorEmpresa()[e.id] || { real: [], prev: [], nao: [] });
  const hist = vis.real.map(x => ['✔', x]).concat(vis.prev.map(x => ['◷', x]), vis.nao.map(x => ['✖', x])).sort((a, b) => b[1].data.localeCompare(a[1].data)).slice(0, 60);
  const adm = isAdm();
  dialogo(`<h3 style="margin-top:0">${esc(nomeEmp(e))}</h3><p class="hint" style="margin-top:-6px">${esc(e.razao || '')}</p>
   <div class="in2">
    ${htmlTipo(e, !adm)}
    <div class="f"><label>Técnica responsável</label><select id="kT" ${adm ? '' : 'disabled'}><option value="">—</option>${tecnicos().map(u => `<option value="${esc(u.id)}" ${e.tecnicoResp === u.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select></div>
    <div class="f"><label>Contrato</label><select id="kC" ${adm ? '' : 'disabled'}>${['Ativo', 'Suspenso'].map(c => `<option ${(e.contrato || 'Ativo') === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    <div class="f"><label>Local / região</label><input id="kL" value="${esc(e.localVisita || '')}" placeholder="Ex.: Distrito Industrial, Centro" ${adm ? '' : 'disabled'}></div>
   </div>
   ${hist.length ? `<div class="grp">Visitas no cronograma</div><div style="max-height:200px;overflow:auto">${hist.map(([i, x]) => `<div class="hint" style="padding:2px 0">${i} ${fmtD(x.data)} · ${x.r ? `${esc(x.r.dados.turno)} · ${esc(nomeUsr(x.r.dados.tecnico))}${(x.r.dados.realizadas || []).length ? ' · ' + esc(x.r.dados.realizadas.join(', ')) : ''}` : 'planilha (histórico)'}</div>`).join('')}</div>` : ''}
   <div class="dlgbar"><button id="kF">Fechar</button><button id="kE">Abrir empresa</button>${adm ? '<button class="pri" id="kS">Salvar</button>' : ''}</div>`, fim => {
    ligaTipo(e); $('#kF').onclick = () => fim(); $('#kE').onclick = () => { fim(); escolher(e.id); };
    if ($('#kS')) $('#kS').onclick = async () => {
      const tp = lerTipo(); if (!tp) return;
      await salvarEmpresa(Object.assign({}, e, tp, { tecnicoResp: $('#kT').value, contrato: $('#kC').value, localVisita: $('#kL').value.trim() }));
      fim(); toast('Empresa atualizada'); if (VIEW) VIEW();
    };
  });
}
/* Alteração de cadastro de empresa: no aparelho e na fila (só administrador) */
async function salvarEmpresa(e, semEnviar) {
  const o = Object.assign({}, e); delete o._pendente;
  await DB.put('empresas', Object.assign({}, o, { _pendente: true }));
  await enfileirar({ tipo: 'empresa', obj: o });
  await carregarMemoria(); status(); if (!semEnviar) sincronizar();
}

/* ===================== IMPORTAR PLANILHA DE VISITAS ===================== */
const nomeN = s => norm(s).replace(/\(suspenso\)/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(ltda|me|epp|sa|s a|cd|loja|matriz|filial|de|da|do|das|dos|e)\b/g, ' ').replace(/\s+/g, ' ').trim();
function lev1(a, b) {   // distância de edição até 1 (para pequenos erros: MAPROM x MAPRON)
  if (a === b) return true; if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, dif = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++dif > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return dif + (a.length - i) + (b.length - j) <= 1;
}
let IDX_EMP = null;
function indiceEmpresas() {
  IDX_EMP = S.empresas.map(e => ({ e, f: nomeN(e.fantasia), r: nomeN(e.razao) })).filter(x => x.f || x.r);
  return IDX_EMP;
}
/* Acha a empresa citada num trecho de texto. Na dúvida (vários candidatos diferentes) não liga nada. */
const tokIgual = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && lev1(a, b));
function acharEmpresa(trecho) {
  const t = nomeN(trecho).replace(/\bpostos\b/g, 'posto').replace(/\bs j\b|\bsj\b/g, 'sao jorge');
  if (t.length < 3) return [];
  const idx = IDX_EMP || indiceEmpresas();
  const matriz = e => /\/0001/.test(e.cnpj || '') ? 1 : 0;   // mesmo nome: prefere a que já tem periodicidade, depois a matriz
  const rank = l => l.slice().sort((a, b) => (b.e.periodicidade ? 1 : 0) - (a.e.periodicidade ? 1 : 0) || matriz(b.e) - matriz(a.e) || (+a.e.codigo || 9e9) - (+b.e.codigo || 9e9));
  const unico = l => { const vistos = new Set(); return rank(l).filter(x => { const k = x.f || x.r; if (vistos.has(k)) return false; vistos.add(k); return true; }); };
  let r = idx.filter(x => x.f === t || x.r === t); if (r.length) return [rank(r)[0].e];
  r = unico(idx.filter(x => x.f && x.f.length >= 4 && (' ' + t + ' ').includes(' ' + x.f + ' '))).sort((a, b) => b.f.length - a.f.length);
  if (r.length) return [r[0].e];
  const tt = t.split(' ');
  for (const igual of [(p, q) => p === q, tokIgual]) {          // primeiro palavras exatas, depois com 1 letra diferente
    r = unico(idx.filter(x => { const ft = (x.f || '').split(' '); return tt.every(p => ft.some(q => igual(p, q))); }));
    if (r.length === 1) return [r[0].e];
    const mesmoTam = r.filter(x => x.f.split(' ').length === tt.length);   // "AVIGRAM" → "AVIGRAN" (e não "AVIGRAN ESCRITÓRIO")
    if (mesmoTam.length === 1) return [mesmoTam[0].e];
    if (r.length) break;
  }
  if (!r.length) { r = unico(idx.filter(x => { const rt = (x.r || '').split(' '); return tt.length >= 2 && tt.every(p => rt.some(q => tokIgual(p, q))); })); if (r.length === 1) return [r[0].e]; }
  return [];
}
const ATIV_CHAVES = [[/check ?list.*(posto|mensal)|visita mensal/, 'Check list mensal posto'], [/check ?list.*(semestral|aud)/, 'Check list inspeção semestral'],
  [/\bdds\b/, 'DDS'], [/trein|integra|nr ?\d+/, 'Treinamento'], [/\bgro\b/, 'GRO'], [/\bpgr\b|levantamento/, 'Levantamento/atualização de PGR'],
  [/cipa/, 'Eleição CIPA'], [/auditoria/, 'Auditoria'], [/investiga/, 'Investigação de acidente'], [/reuni/, 'Reunião com o cliente'], [/acompanh|plano de a[cç]/, 'Acompanhamento de Plano de Ação']];
/* Interpreta o texto de uma célula: empresas reconhecidas, atividades e o que sobrou */
function lerCelula(txt) {
  const empresas = [], atividades = [], soltos = [];
  const add = e => { if (e && !empresas.includes(e.id)) empresas.push(e.id); };
  let prefixo = '';
  String(txt).split(/\n+/).map(l => l.trim()).filter(Boolean).forEach(l => {
    // códigos: "AVVIO (COD 5)"
    l = l.replace(/\(\s*cod\.?\s*(\d+)\s*\)/gi, (m, c) => { add(S.empresas.find(e => String(e.codigo) === c)); return ' '; });
    const semHora = l.replace(/\d{1,2}[:h]\d{2}/gi, ' '), n = norm(semHora);
    const ativ = ATIV_CHAVES.filter(([re]) => re.test(n)).map(([, a]) => a);
    ativ.forEach(a => { if (!atividades.includes(a)) atividades.push(a); });
    if (/^postos? (sao |s\.? ?)?jorge\s*$/.test(n.trim())) { prefixo = 'posto sao jorge'; return; }
    if (ativ.length && !/^postos?\b/.test(n) && !/:/.test(semHora)) return;
    const base = semHora.replace(/^[^:]*:/, m => /escrit|pgr/i.test(m) ? ' ' : m).replace(/c\/.*$/i, ' ').replace(/\b(atualiza\S*|novo pgr|e av psi|av psi)\b/gi, ' ');
    base.split(/[\/,;]| e (?=[A-ZÀ-Ú])| - /).map(x => x.trim()).filter(x => x.length >= 2).forEach(seg => {
      if (ATIV_CHAVES.some(([re]) => re.test(norm(seg))) && !/^postos?\b/.test(norm(seg))) return;
      const achou = (prefixo && acharEmpresa(prefixo + ' ' + seg)[0]) || acharEmpresa(seg)[0];
      if (achou) add(achou);
      else if (!/^(posto|postos)( s(ao|\.)? ?jorge)?$/i.test(norm(seg)) && nomeN(seg).replace(/[^a-z0-9]/g, '').length >= 2) soltos.push(seg);
    });
  });
  return { empresas, atividades, soltos };
}
const dataCel = v => v instanceof Date ? new Date(v.getTime() - v.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) : '';

/* Lê uma aba no formato do cronograma semanal (DEZ, NOV…) */
function lerAbaCronograma(ws) {
  const linhas = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
  const merges = ws['!merges'] || [];
  const mergeDe = (r, c) => merges.find(m => m.s.r === r && m.s.c === c);
  const dentroMerge = (r, c) => merges.some(m => r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c && !(m.s.r === r && m.s.c === c));
  const itens = []; let cols = null, tecAtual = '';
  for (let r = 0; r < linhas.length; r++) {
    const L = linhas[r] || [];
    const datas = L.map((v, c) => [c, dataCel(v)]).filter(x => x[1]);
    if (datas.length >= 3) { cols = datas; tecAtual = ''; continue; }
    if (!cols) continue;
    const a = L[0] != null ? String(L[0]).trim() : '', b = L[1] != null ? norm(String(L[1])) : '';
    if (!a && /cronograma|semana|segunda|terca|^[a-z]+\/\d{2}/.test(norm(L.filter(x => x != null).join(' ')))) continue;
    if (a) tecAtual = a;
    let turno = /manh/.test(b) ? 'Manhã' : /tard/.test(b) ? 'Tarde' : '';
    const aviso = !a && !b && !tecAtual;
    cols.forEach(([c, iso]) => {
      const v = L[c]; if (v == null || String(v).trim() === '' || dentroMerge(r, c)) return;
      const m = mergeDe(r, c), diasCob = m ? cols.filter(([cc]) => cc >= m.s.c && cc <= m.e.c).map(x => x[1]) : [iso];
      let tu = turno; if (m && m.e.r > m.s.r) tu = 'Dia todo'; if (!tu) tu = 'Dia todo';
      const txt = String(v).trim();
      if (diasCob.length > 1 && !aviso) itens.push({ data: diasCob[0], tec: tecAtual, turno: 'Dia todo', texto: txt, periodo: `${fmtD(diasCob[0]).slice(0, 5)} a ${fmtD(diasCob[diasCob.length - 1]).slice(0, 5)}` });
      else diasCob.forEach(dia => itens.push({ data: dia, tec: aviso ? '' : tecAtual, turno: aviso ? 'Aviso' : tu, texto: txt }));
    });
  }
  return itens;
}
function mapaTecnicas(nomes) {
  const us = S.usuarios.filter(u => u.ativo === 'Sim'), m = {};
  nomes.forEach(n => {
    const k = norm(n).split(' ')[0];
    const u = us.find(x => norm(x.nome).split(' ')[0] === k) || us.find(x => norm(x.nome).split(' ')[0].startsWith(k) && k.length >= 4) || us.find(x => norm(x.nome).split(' ').includes(k));
    m[n] = u ? u.id : '';
  });
  return m;
}
function telaImportarVisitas() {
  if (!isAdm()) return mural();
  VIEW = null;
  $('#view').innerHTML = topo('Importar planilha de visitas') + `<div class="sec"><h2>Planilha de programação de visitas (.xlsx)</h2><div style="padding:14px">
   <p>Escolha a planilha e o que importar. Nada é gravado antes da sua conferência.</p>
   <input type="file" id="iF" accept=".xlsx,.xls"><div id="iP" style="margin-top:12px"></div></div></div>`;
  ligaVolta(administracao);
  $('#iF').onchange = async e => {
    const arq = e.target.files[0]; if (!arq) return;
    busy(true, 'Lendo planilha…');
    let wb; try { await carregaXlsx(); wb = XLSX.read(await arq.arrayBuffer(), { type: 'array', cellDates: true }); } catch (x) { toast(x.message, 5000); return; } finally { busy(false); }
    indiceEmpresas();
    $('#iP').innerHTML = `<div class="toolbar"><select id="iA">${wb.SheetNames.map(n => `<option ${/^dez/i.test(n) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
     <button class="pri" id="iC">Previsão do cronograma desta aba</button>${wb.Sheets['GERAL'] ? '<button id="iG">Periodicidades (aba GERAL)</button>' : ''}</div><div id="iR"></div>`;
    $('#iC').onclick = () => previaCronograma(wb.Sheets[$('#iA').value], $('#iA').value);
    if ($('#iG')) $('#iG').onclick = () => previaGeral(wb.Sheets['GERAL']);
  };
}
function previaCronograma(ws, aba) {
  const brutos = lerAbaCronograma(ws), h = hoje();
  if (!brutos.length) return $('#iR').innerHTML = '<div class="erro">Não encontrei semanas nesta aba (linhas com datas de segunda a sexta).</div>';
  const nomes = [...new Set(brutos.filter(x => x.tec).map(x => x.tec))], mapa = mapaTecnicas(nomes);
  let soFuturo = false, passadoRealizado = true;
  const draw = () => {
    const itens = brutos.filter(x => !soFuturo || x.data >= h);
    const regs = itens.map(x => {
      const t = norm(x.texto);
      if (x.turno === 'Aviso' || /^(feriado|recesso)/.test(t)) return Object.assign({ tipo: 'aviso' }, x);
      if (/^(falta|ferias|folga|atestado)/.test(t)) return Object.assign({ tipo: 'folga' }, x);
      return Object.assign({ tipo: 'visita' }, x, lerCelula(x.texto));
    });
    const avisosUnicos = {}; regs.forEach(r => { if (r.tipo === 'aviso') avisosUnicos[r.data + '|' + norm(r.texto)] = r; });
    const vis = regs.filter(r => r.tipo === 'visita'), avs = Object.values(avisosUnicos), folgas = regs.filter(r => r.tipo === 'folga');
    const usOpts = sel => `<option value="">— ignorar —</option>` + S.usuarios.filter(u => u.ativo === 'Sim').map(u => `<option value="${esc(u.id)}" ${sel === u.id ? 'selected' : ''}>${esc(u.nome)} (${esc(u.perfil)})</option>`).join('');
    const ja = agenda().filter(r => r.dados.importacao === aba).length;
    $('#iR').innerHTML = `<div class="sec"><h2>Conferência – aba ${esc(aba)}</h2><div style="padding:14px">
     <div class="f"><label>O que importar</label><div class="opts">
      <label><input type="radio" name="iQ" value="tudo" ${soFuturo ? '' : 'checked'}>A aba inteira (${fmtD(brutos.map(x => x.data).sort()[0])} a ${fmtD(brutos.map(x => x.data).sort().pop())})</label>
      <label><input type="radio" name="iQ" value="futuro" ${soFuturo ? 'checked' : ''}>Só de hoje (${fmtD(h)}) em diante</label></div></div>
     ${soFuturo ? '' : `<label class="hint" style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" id="iPR" style="width:auto" ${passadoRealizado ? 'checked' : ''}>Visitas de dias que já passaram entram como <b>realizadas</b> (sem precisar de confirmação das técnicas)</label>`}
     <div class="grp">Técnicas da planilha</div>${nomes.map(n => `<div class="toolbar"><b style="min-width:110px">${esc(n)}</b><select data-tn="${esc(n)}">${usOpts(mapa[n])}</select></div>`).join('')}
     <div class="grp">${vis.length} visita(s) · ${avs.length} aviso(s)</div>
     <div style="overflow:auto;max-height:420px"><table class="list"><thead><tr><th>Data</th><th>Técnica</th><th>Turno</th><th>Planilha</th><th>Empresas reconhecidas</th><th>Atividades</th></tr></thead><tbody>
     ${regs.filter(r => r.tipo !== 'aviso').map(r => `<tr><td style="white-space:nowrap">${fmtD(r.data)}${r.periodo ? '<br><span class="hint">(' + esc(r.periodo) + ')</span>' : ''}</td><td>${esc(r.tec)}</td><td>${esc(r.turno)}</td><td style="white-space:pre-wrap;font-size:12px">${esc(r.texto)}</td>
      <td>${r.tipo === 'folga' ? '<span class="tag s-na">folga / ausência</span>' : r.empresas.map(id => `<span class="chip">${esc(nomeEmp(empresa(id)))}</span>`).join('') + (r.soltos.length ? `<span class="tag s-ab" title="Fica como texto na visita">não reconhecido: ${esc(r.soltos.join(', '))}</span>` : '')}</td>
      <td style="font-size:12px">${esc((r.atividades || []).join(', '))}</td></tr>`).join('')}
     ${avs.map(r => `<tr><td>${fmtD(r.data)}</td><td colspan="2"><span class="tag s-pe">Aviso</span></td><td colspan="3">${esc(r.texto)}</td></tr>`).join('')}
     </tbody></table></div>
     ${ja ? `<div class="aviso" style="margin-top:10px">Esta aba já foi importada antes (${ja} lançamento(s)). Ao importar de novo, os lançamentos anteriores <b>ainda não confirmados</b> desta importação serão substituídos.</div>` : ''}
     <div class="toolbar" style="margin-top:10px"><div class="sp"></div><button class="pri" id="iOk">Importar para o cronograma</button></div></div></div>`;
    $$('input[name=iQ]').forEach(x => x.onchange = () => { soFuturo = x.value === 'futuro'; draw(); });
    if ($('#iPR')) $('#iPR').onchange = e => { passadoRealizado = e.target.checked; };
    $$('[data-tn]').forEach(s => s.onchange = () => { mapa[s.dataset.tn] = s.value; });
    $('#iOk').onclick = async () => {
      const gravar = vis.filter(r => mapa[r.tec]);
      if (!(await confirma(`Gravar ${gravar.length} visita(s) e ${avs.length} aviso(s) no cronograma?${vis.length - gravar.length ? ` ${vis.length - gravar.length} visita(s) de técnicas marcadas como "ignorar" ficam de fora.` : ''}`, 'Importar'))) return;
      busy(true, 'Gravando no cronograma…');
      try {
        for (const r of agenda().filter(r => r.dados.importacao === aba && (!r.dados.status || r.dados.status === 'Prevista' || r.dados.confirmadoPor === 'importação') && (!soFuturo || r.dados.data >= h))) await excluirRegistro(r);
        for (const r of gravar) {
          const feita = !soFuturo && passadoRealizado && r.data < h;
          await salvarRegistro('agenda', null, r.data, { data: r.data, turno: r.turno, tecnico: mapa[r.tec], empresas: r.empresas, atividades: r.atividades, local: r.soltos.join(', '),
            obs: (r.periodo ? '(' + r.periodo + ') ' : '') + r.texto.replace(/\n+/g, ' · '), status: feita ? 'Realizada' : 'Prevista', realizadas: feita ? r.atividades : [],
            confirmadoPor: feita ? 'importação' : '', importacao: aba }, '*', true);
        }
        for (const r of folgas.filter(r => mapa[r.tec])) await salvarRegistro('agenda', null, r.data, { data: r.data, turno: r.turno === 'Aviso' ? 'Dia todo' : r.turno, tecnico: mapa[r.tec], tipo: 'folga', empresas: [], atividades: [], obs: r.texto, status: 'Prevista', importacao: aba }, '*', true);
        for (const r of avs) await salvarRegistro('agenda', null, r.data, { data: r.data, turno: 'Aviso', tecnico: '', empresas: [], atividades: [], obs: r.texto, status: 'Prevista', importacao: aba }, '*', true);
      } finally { busy(false); }
      sincronizar(); toast(`Importado: ${gravar.length} visita(s) e ${avs.length} aviso(s)`, 5000);
      CW = segunda(soFuturo ? h : (gravar.length ? gravar.map(r => r.data).sort()[0] : h)); cronograma();
    };
  };
  draw();
}
const PER_PLANILHA = [[/diari/, 'Diária'], [/quinzen/, 'Quinzenal'], [/semanal/, 'Semanal'], [/bimens|bimestr/, 'Bimestral'], [/mensal/, 'Mensal'], [/trim/, 'Trimestral'], [/\bsem\b|semestr/, 'Semestral'], [/anual/, 'Anual']];
function previaGeral(ws) {
  const linhas = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
  const ini = linhas.findIndex(l => l && norm(String(l[0] || '')) === 'empresa');
  const h = hoje(), colDatas = (linhas[ini] || []).map((v, c) => [c, dataCel(v)]).filter(x => x[1] && x[1] < h);
  let comHist = true;
  const tecs = mapaTecnicas(['MANU', 'MANOELA', 'BARBARA', 'DANI', 'DANIELLE', 'JESSICA', 'HUGO', 'LEIDA', 'JOSE']);
  tecs.MANU = tecs.MANU || tecs.MANOELA;
  const itens = [];
  for (let i = ini + 1; i < linhas.length; i++) {
    const l = linhas[i]; if (!l || !l[0]) continue;
    const nome = String(l[0]).trim(), pp = norm(String(l[3] || ''));
    const per = (PER_PLANILHA.find(([re]) => re.test(pp)) || [, pp ? 'Sob demanda' : ''])[1];
    const tecTxt = norm(String(l[1] || '')), tk = Object.keys(tecs).find(k => tecTxt.includes(norm(k)));
    const achou = acharEmpresa(nome.replace(/\(suspenso\)/i, ''));
    const datas = colDatas.filter(([c]) => { const v = l[c]; if (v == null) return false; const t = norm(String(v)).trim(); return t && !/deixou|ferias|ñ|nao |nao$|suspen/.test(t); }).map(x => x[1]);
    itens.push({ nome, per, perTxt: String(l[3] || ''), local: String(l[2] || '').trim(), tec: tk ? tecs[tk] : '', susp: /suspenso/i.test(nome), emp: achou.length ? achou[0].id : '', opc: [], ok: true, datas });
  }
  const draw = () => {
    $('#iR').innerHTML = `<div class="sec"><h2>Conferência – periodicidades (aba GERAL)</h2><div style="padding:14px">
     <label class="hint" style="display:flex;gap:6px;align-items:center;margin-bottom:6px"><input type="checkbox" id="gH" style="width:auto" ${comHist ? 'checked' : ''}>Importar também o histórico de visitas realizadas (dias marcados antes de hoje: ${itens.reduce((n, x) => n + (x.emp ? x.datas.length : 0), 0)} visitas)</label>
     <p class="hint">${itens.filter(x => x.emp).length} de ${itens.length} linhas ligadas a uma empresa do cadastro. Para as demais, busque a empresa ou deixe sem importar. "PGR", "DIR", "AV PSI" e similares viram <b>Sob demanda</b>.</p>
     <div style="overflow:auto;max-height:460px"><table class="list"><thead><tr><th></th><th>Planilha</th><th>Empresa no portal</th><th>Periodicidade</th><th>Técnica</th></tr></thead><tbody>
     ${itens.map((x, i) => `<tr><td><input type="checkbox" data-ok="${i}" style="width:auto" ${x.ok && x.emp ? 'checked' : ''} ${x.emp ? '' : 'disabled'}></td>
      <td><b>${esc(x.nome)}</b><br><span class="hint">${esc(x.perTxt)}${x.local ? ' · ' + esc(x.local) : ''}${x.datas.length ? ' · ' + x.datas.length + ' visita(s) em ' + h.slice(0, 4) : ''}</span></td>
      <td>${x.emp ? `<span class="chip">${esc(nomeEmp(empresa(x.emp)))}</span>` : ''}${x.opc.length > 1 && !x.emp ? x.opc.map(id => `<button class="sm" data-pick="${i}" data-e="${esc(id)}">${esc(nomeEmp(empresa(id)))}</button>`).join(' ') : ''}
       <input data-q="${i}" placeholder="${x.emp ? 'trocar…' : 'buscar empresa…'}" style="margin-top:4px;font-size:12px;padding:4px 6px"><div data-r="${i}"></div></td>
      <td><select data-per="${i}">${['', ...PERIODOS].map(p => `<option ${x.per === p ? 'selected' : ''}>${p}</option>`).join('')}</select>${x.susp ? '<br><span class="tag s-na">suspenso</span>' : ''}</td>
      <td><select data-tec="${i}"><option value="">—</option>${tecnicos().map(u => `<option value="${esc(u.id)}" ${x.tec === u.id ? 'selected' : ''}>${esc(u.nome.split(' ')[0])}</option>`).join('')}</select></td></tr>`).join('')}
     </tbody></table></div>
     <div class="toolbar" style="margin-top:10px"><div class="sp"></div><button class="pri" id="gOk">Gravar periodicidades</button></div></div></div>`;
    $$('[data-ok]').forEach(c => c.onchange = () => { itens[+c.dataset.ok].ok = c.checked; });
    $('#gH').onchange = e => { comHist = e.target.checked; };
    $$('[data-per]').forEach(c => c.onchange = () => { itens[+c.dataset.per].per = c.value; });
    $$('[data-tec]').forEach(c => c.onchange = () => { itens[+c.dataset.tec].tec = c.value; });
    $$('[data-pick]').forEach(b => b.onclick = () => { const x = itens[+b.dataset.pick]; x.emp = b.dataset.e; x.ok = true; draw(); });
    $$('[data-q]').forEach(inp => { const i = +inp.dataset.q; buscaEmpresa(`[data-q="${i}"]`, `[data-r="${i}"]`, id => { itens[i].emp = id; itens[i].ok = true; draw(); }); });
    $('#gOk').onclick = async () => {
      const gravar = itens.filter(x => x.ok && x.emp);
      if (!(await confirma(`Gravar periodicidade, técnica e situação de ${gravar.length} empresa(s)?`, 'Gravar'))) return;
      busy(true, 'Gravando…');
      try { for (const x of gravar) { const e = empresa(x.emp); await salvarEmpresa(Object.assign({}, e, { periodicidade: x.per, tecnicoResp: x.tec || e.tecnicoResp || '', contrato: x.susp ? 'Suspenso' : 'Ativo', localVisita: x.local || e.localVisita || '' },
        comHist ? { histVisitas: [...new Set(String(e.histVisitas || '').split(',').filter(Boolean).concat(itens.filter(y => y.ok && y.emp === x.emp).flatMap(y => y.datas)))].sort().join(',') } : {}), true); } }
      finally { busy(false); }
      sincronizar(); toast(`Periodicidades gravadas: ${gravar.length} empresa(s)`, 5000); controleVisitas();
    };
  };
  draw();
}

/* ===================== MURAL DE AVISOS (tela inicial) ===================== */
let MW = '';   // semana mostrada no mural (vazio = a atual)
function mural() {
  if (S.token && ehCliente()) return indLista();
  if (!S.token) return telaLogin();
  const novM = pessoasMsg().map(p => [p, nNovas(p.id)]).filter(x => x[1]);
  VIEW = mural; SUJO = false; menu('mural');
  $('#empTopo').textContent = 'Mural de avisos';
  const h = hoje(), seg = semanaV(), sex = addDias(seg, 4);
  const sem = agenda().filter(r => r.dados.data >= seg && r.dados.data <= sex).sort((a, b) => a.dados.data.localeCompare(b.dados.data) || (a.dados.turno || '').localeCompare(b.dados.turno || ''));
  const meusHoje = sem.filter(r => r.dados.data === h && r.dados.tecnico === S.user.id);
  // visitas de dias passados que ninguém confirmou
  const semConf = agenda().filter(r => r.dados.tecnico && !ehFolga(r.dados) && r.dados.data < h && (!r.dados.status || r.dados.status === 'Prevista'))
    .sort((a, b) => a.dados.data.localeCompare(b.dados.data) || (a.dados.turno || '').localeCompare(b.dados.turno || ''));
  const minhasConf = semConf.filter(r => r.dados.tecnico === S.user.id);
  const linhaConf = (r, nomeTec) => `<div class="hoje"><div><b>${fmtD(r.dados.data)}</b> · ${esc(r.dados.turno)}${nomeTec ? ' · ' + esc(nomeUsr(r.dados.tecnico)) : ''} · <b>${esc(ondeVisita(r.dados))}</b>${ativPrev(r.dados).length ? `<br><span class="hint">${esc(ativPrev(r.dados).join(' · '))}</span>` : ''}</div><div>${podeAgenda(r) ? `<button class="sm" data-cf="${esc(r.id)}">Confirmar</button>` : ''}</div></div>`;
  const blocoTec = minhasConf.length ? `<div class="conf">
     <p class="hint" style="margin:4px 0 6px">Visitas de dias anteriores que ainda não foram confirmadas. Informe se foi realizada.</p>${minhasConf.map(r => linhaConf(r)).join('')}</div>` : '';
  const avisos = sem.filter(r => !r.dados.tecnico);
  const val = alertasValidade(), venc = val.filter(x => x.st === 'vencido'), prox = val.filter(x => x.st === 'avencer');
  const aCipa = alertasCipa();
  const linhaVal = x => `<tr class="cl" data-emp="${esc(x.empresa)}" data-go="val"><td><b>${esc(nomeEmp(empresa(x.empresa)))}</b><br><span class="hint">${esc(x.doc.nome)}</span></td><td style="white-space:nowrap">${fmtD(x.d.vencimento)}</td><td>${tagVal(x)}</td></tr>`;
  // Cada linha abre a sua lista ali mesmo,
  // e o que aparece aqui não se repete no resto do mural.
  // Precisa de atenção: cada pessoa vê só o que depende dela, mais os documentos vencidos de todas as empresas
  // (a técnica também: nem sempre ela atende a mesma empresa). O restante fica na página de cada empresa; o que ainda vai vencer, em Próximos vencimentos.
  const URG = 7, cProx = aCipa.filter(x => !x.atr);
  const pl = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
  const tab = l => `<table class="list"><tbody>${l}</tbody></table>`;
  const at = (cor, tag, tit, quem, corpo) => `<details><summary><span class="tag ${cor}">${tag}</span><p><b>${tit}</b>${quem ? ' · ' + quem : ''}</p><em class="i i-vai"></em></summary><div class="atc">${corpo}</div></details>`;
  const nomes = ids => { const u = [...new Set(ids)].map(id => nomeEmp(empresa(id))); return esc(u.slice(0, 3).join(', ')) + (u.length > 3 ? ` e mais ${u.length - 3}` : ''); };
  const its = perm().interno ? itensInternos().filter(x => x.st === 'vencido' || x.st === 'avencer') : [], intU = its.filter(x => x.dias <= URG), intP = its.filter(x => x.dias > URG);
  const linhaInt = (x, pre) => `<tr class="cl" data-int="${esc(x.r.id)}"><td><b>${esc(x.d.nome)}</b><br><span class="hint">${pre || ''}${esc(INT_TIPOS[x.d.tipo].um)}${x.d.detalhe ? ' · ' + esc(x.d.detalhe) : ''}</span></td><td style="white-space:nowrap">${fmtD(x.d.vencimento)}</td><td>${tagVal(x)}</td></tr>`;
  const trM = edTr() && !isAdm() ? trRegs('turma').filter(r => empresa(r.empresa)).map(r => ({ r, a: acaoTr(r) })).filter(x => x.a && x.a.aviso) : [], trV = perm().trei ? empsTr().flatMap(id => validTr(id).filter(x => stTr(x)[2] < 2).map(x => ({ id, x, dias: difDias(h, x.venc) }))) : [];
  // treinamentos a vencer: por empresa, curso e data. Os vencidos ficam na página da empresa e em Treinamentos
  const trP = {}; trV.filter(t => t.dias >= 0).forEach(({ id, x, dias }) => { const k = id + '|' + x.cursoId + '|' + x.venc, g = trP[k] = trP[k] || { id, dias, curso: x.curso, venc: x.venc, n: 0 }; g.n += x.n != null ? x.n : x.pk ? 1 : 0; });
  /* a secretária cuida dos treinamentos: vê também os que já venceram, por empresa, curso e data */
  const trE = {}; if (edTr() && !isAdm()) trV.filter(t => t.dias < 0).forEach(({ id, x, dias }) => { const k = id + '|' + x.cursoId + '|' + x.venc, g = trE[k] = trE[k] || { id, dias, curso: x.curso, venc: x.venc, n: 0 }; g.n += x.n != null ? x.n : x.pk ? 1 : 0; });
  const trVe = Object.values(trE).sort((a, b) => a.dias - b.dias);
  const linhaTrP = g => `<tr class="cl" data-tre="${esc(g.id)}"><td><b>${esc(nomeEmp(empresa(g.id)))}</b><br><span class="hint">Treinamento · ${esc(g.curso)}${g.n ? ' · ' + pl(g.n, 'pessoa', 'pessoas') : ''}</span></td><td style="white-space:nowrap">${fmtD(g.venc)}</td><td>${tagVal({ st: 'avencer', dias: g.dias })}</td></tr>`;
  // Próximos vencimentos: documentos, treinamentos e controle interno juntos, o que vence antes primeiro
  const proxT = [...prox.map(x => [x.dias, linhaVal(x)]), ...Object.values(trP).map(g => [g.dias, linhaTrP(g)]), ...intP.map(x => [x.dias, linhaInt(x, 'Controle interno Romseg · ')])].sort((a, b) => a[0] - b[0]).map(x => x[1]);
  const tarM = perm().tar ? tarefas().flatMap(avisosTar) : [];
  // solicitações: o administrador vê as que faltam alocar; os outros acompanham as próprias (pendentes e respondidas nos últimos 7 dias)
  const solP = isAdm() ? solAbertas() : [], solM = perm().sol && !isAdm() ? solTodas().filter(r => r.criadoPorId === S.user.id && (stSol(r) === 'Pendente' || (r.dados.status !== 'Cancelada' && diaLocal(r.dados.decididoEm) >= addDias(h, -7)))) : [];
  const linhaSol = r => `<tr class="cl" data-sol="${esc(r.id)}"><td><b>${esc(nomeEmp(empresa(r.empresa)))}</b><br><span class="hint">${esc(txtSol(r))}${isAdm() ? ' · ' + esc(nomeUsr(r.criadoPorId)) : ''}</span></td><td>${isAdm() ? `<span class="tag ${r.dados.data < h ? 's-nc' : 's-ab'}">${fmtD(r.dados.data).slice(0, 5)} às ${esc(r.dados.hora)}</span>` : tagSol(r)}</td></tr>`;
  // pendências: cada pessoa vê as suas, inclusive o administrador; as da equipe ficam na página da empresa. Ações do plano aparecem só para o responsável; visitas, CIPA e ações atrasadas já têm a linha própria.
  const pds = podePend() ? [...new Set(S.registros.filter(r => ['inspecao', 'auditoria', 'comportamental', 'extintor', 'pendencia', 'rio', 'plano', 'cipa'].includes(r.modulo) && !r.excluido && empresa(r.empresa)).map(r => r.empresa))]
    .flatMap(id => pendencias(id).filter(x => x.tipo === 'acao' ? x.quemId === S.user.id : ['inspecao', 'auditoria', 'pendencia'].includes(x.tipo) && x.quemId === S.user.id).map(x => Object.assign(x, { emp: id }))).sort(ordPend) : [];
  // a secretária não vê as pendências dos clientes: só as ações em que ela é a responsável, que abrem ali mesmo no mural
  const minhasAc = !podePend() && !ehCliente() ? [...new Set(S.registros.filter(r => ['rio', 'auditoria', 'comportamental', 'extintor', 'plano', 'cipa'].includes(r.modulo) && !r.excluido && empresa(r.empresa)).map(r => r.empresa))]
    .flatMap(id => pendencias(id).filter(x => x.tipo === 'acao' && x.quemId === S.user.id).map(x => Object.assign(x, { emp: id }))).sort(ordPend) : [];
  const linhaCipa = x => `<tr class="cl" data-emp="${esc(x.emp)}" data-go="cipa"><td><b>${esc(nomeEmp(empresa(x.emp)))}</b><br><span class="hint">${esc(x.txt)}</span></td><td><span class="tag ${x.atr ? 's-nc' : 's-ab'}">${x.atr ? 'Atrasado' : 'Próximo'}</span></td></tr>`;
  const rascM = isAdm() ? rascTodos().filter(x => !x.quem || mesmoNome(x.quem, S.user.nome)) : [];
  // campanhas: a técnica vê as das empresas em que é a responsável (a partir de 7 dias antes); a secretária, as atrasadas e as que não têm técnica responsável
  const cmpM = ehCliente() ? [] : S.empresas.filter(e => e.contrato !== 'Suspenso' && (ehTec() ? e.tecnicoResp === S.user.id : edTr() && !isAdm())).flatMap(e => campPend(e.id, 7).filter(x => ehTec() || x.s[2] === 'atr' || !e.tecnicoResp).map(x => Object.assign(x, { emp: e.id }))).sort((a, b) => a.r.dados.fim.localeCompare(b.r.dados.fim));
  const atencao = [
    novM.length ? at('s-pe', pl(novM.reduce((n, x) => n + x[1], 0), 'nova', 'novas'), 'Mensagens para você', esc(novM.map(x => String(x[0].nome).split(' ')[0]).join(', ')), tab(novM.map(([p, n]) => `<tr class="cl" data-msg="${esc(p.id)}"><td><b>${esc(p.nome)}</b><br><span class="hint">${esc((ultMsg(p.id) ? resMsg(ultMsg(p.id)) : '').slice(0, 90))}</span></td><td><span class="tag s-pe">${pl(n, 'nova', 'novas')}</span></td></tr>`).join(''))) : '',
    venc.length ? at('s-nc', pl(venc.length, 'vencido', 'vencidos'), 'Documentos vencidos', nomes(venc.map(x => x.empresa)), tab(venc.map(linhaVal).join(''))) : '',
    intU.length ? at(intU.some(x => x.dias < 0) ? 's-nc' : 's-ab', pl(intU.length, 'item', 'itens'), 'Controle interno Romseg', intU.filter(x => x.dias < 0).length ? pl(intU.filter(x => x.dias < 0).length, 'vencido', 'vencidos') : `vence em até ${URG} dias`, tab(intU.map(x => linhaInt(x)).join(''))) : '',
    blocoTec ? at('s-na', pl(minhasConf.length, 'visita', 'visitas'), 'Suas visitas sem confirmação', `a mais antiga é de ${fmtD(minhasConf[0].dados.data)}`, blocoTec) : '',
    solP.length ? at(solP.some(r => r.dados.data < h) ? 's-nc' : 's-ab', pl(solP.length, 'pedido', 'pedidos'), 'Solicitações para alocar', nomes(solP.map(r => r.empresa)), tab(solP.map(linhaSol).join(''))) : '',
    rascM.length ? at('s-ab', pl(rascM.length, 'RIO', 'RIOs'), 'RIOs em aberto, ainda não salvos', nomes(rascM.map(x => x.emp)), tab(rascM.map(x => `<tr class="cl" data-rm="${esc(x.id)}" data-re="${esc(x.emp)}"><td><b>${esc(nomeEmp(empresa(x.emp)))}</b><br><span class="hint">${esc(['Começado por ' + (x.quem || S.user.nome), x.d.tipoOcorr, x.d.nome].filter(Boolean).join(' · '))}</span></td><td style="white-space:nowrap">${fmtD(diaLocal(x.em))}</td><td>${TAG_RASC}</td></tr>`).join(''))) : '',
    trM.length ? at(trM.some(x => x.a.cor === 's-nc') ? 's-nc' : 's-ab', pl(trM.length, 'turma', 'turmas'), 'Treinamentos para providenciar', nomes(trM.map(x => x.r.empresa)), tab(trM.map(x => `<tr class="cl" data-trm="${esc(x.r.id)}" data-tk="${x.a.k}"><td><b>${esc(nomeEmp(empresa(x.r.empresa)))}</b><br><span class="hint">${esc(x.r.dados.curso)} · ${esc(x.a.nome)}</span></td><td><span class="tag ${x.a.cor}">${esc(x.a.txt)}</span></td></tr>`).join(''))) : '',
    trVe.length ? at('s-nc', pl(trVe.length, 'vencido', 'vencidos'), 'Treinamentos vencidos nos clientes', nomes(trVe.map(g => g.id)), tab(trVe.map(g => `<tr class="cl" data-tre="${esc(g.id)}"><td><b>${esc(nomeEmp(empresa(g.id)))}</b><br><span class="hint">${esc(g.curso)}${g.n ? ' · ' + pl(g.n, 'pessoa', 'pessoas') : ''}</span></td><td style="white-space:nowrap">${fmtD(g.venc)}</td><td>${tagVal({ st: 'vencido', dias: g.dias })}</td></tr>`).join(''))) : '',
    tarM.length ? at(tarM.some(x => x.cor === 's-nc') ? 's-nc' : 's-ab', pl(tarM.length, 'aviso', 'avisos'), 'Processos: prazos e avisos', nomes(tarM.map(x => x.r.empresa)), tab(tarM.map(x => `<tr class="cl" data-tar="${esc(x.r.id)}" data-tk="${esc(x.k)}"><td><b>${esc(nomeEmp(empresa(x.r.empresa)))}</b><br><span class="hint">${esc(modTar(x.r.dados).nome)} · ${esc(x.nome)}</span></td><td><span class="tag ${x.cor}">${esc(x.txt)}</span></td></tr>`).join(''))) : '',
    pds.length ? at(pds.some(x => x.dest) ? 's-nc' : 's-ab', pl(pds.length, 'pendência', 'pendências'), 'Suas pendências nos clientes', pds.some(x => x.dest) ? pl(pds.filter(x => x.dest).length, 'em destaque', 'em destaque') : nomes(pds.map(x => x.emp)), tab(pds.map(x => `<tr class="cl" data-abre="${esc(x.emp)}"><td><b>${esc(nomeEmp(empresa(x.emp)))}</b><br><span class="hint">${esc(x.txt)}</span></td><td>${tagPend(x)}</td></tr>`).join(''))) : '',
    cmpM.length ? at(cmpM.some(x => x.s[2] === 'atr') ? 's-nc' : 's-ab', pl(cmpM.length, 'campanha', 'campanhas'), 'Campanhas para fazer nos clientes', nomes(cmpM.map(x => x.emp)), tab(cmpM.map(x => `<tr class="cl" data-emp="${esc(x.emp)}" data-go="dds"><td><b>${esc(nomeEmp(empresa(x.emp)))}</b><br><span class="hint">${esc(x.r.dados.tema)}${empresa(x.emp).tecnicoResp ? '' : ' · empresa sem técnica responsável'}</span></td><td><span class="tag ${x.s[0]}">${x.s[1]}</span></td></tr>`).join(''))) : '',
    minhasAc.length ? at(minhasAc.some(x => x.dest) ? 's-nc' : 's-ab', pl(minhasAc.length, 'ação', 'ações'), 'Suas ações nos clientes', nomes(minhasAc.map(x => x.emp)), tab(minhasAc.map((x, i) => `<tr class="cl" data-mac="${i}"><td><b>${esc(nomeEmp(empresa(x.emp)))}</b><br><span class="hint">${esc(x.txt)}</span></td><td>${tagPend(x)}</td></tr>`).join(''))) : '',
  ].join('');
  // semana resumida (no celular aparece só a agenda da própria pessoa)
  const segV = MW || seg, sexV = addDias(segV, 4), semV = MW ? agenda().filter(r => r.dados.data >= segV && r.dados.data <= sexV).sort((a, b) => a.dados.data.localeCompare(b.dados.data) || (a.dados.turno || '').localeCompare(b.dados.turno || '')) : sem;
  // o técnico vê só o cronograma dele; administrador e secretária veem o de todos
  const idsSem = ehTec() ? [S.user.id] : tecnicos().map(u => u.id); if (!ehTec()) semV.forEach(r => { if (r.dados.tecnico && !idsSem.includes(r.dados.tecnico)) idsSem.push(r.dados.tecnico); });
  const diasSem = SEMANA.map((n, i) => ({ n: n.slice(0, 3), iso: addDias(segV, i) }));
  const sitV = d => d.status && d.status !== 'Prevista' ? `<small class="${d.status === 'Não realizada' ? 'late' : 'okv'}">${esc(d.status === 'Realizada em outra empresa' ? 'Foi em ' + nomeEmp(empresa(d.empresaRealizada)) : d.status)}</small>` : '';
  const celSem = (id, iso) => semV.filter(r => r.dados.tecnico === id && r.dados.data === iso).map(r => { const d = r.dados;
    return ehFolga(d) ? `<div class="v na">${rotSV(d)}${d.tipo === 'folga' ? '' : `<small>${esc([d.turno, d.hora, d.obs].filter(Boolean).join(' · '))}</small>`}</div>` : `<div class="v" data-v="${esc(r.id)}">${esc(ondeVisita(d))}<small>${esc([d.turno, d.hora, ...ativPrev(d)].filter(Boolean).join(' · '))}</small>${sitV(d)}</div>`; }).join('');
  const navSem = ehTec() ? `<span class="cbtns"><button class="sm" data-mw="-7" aria-label="Semana anterior"><em class="i i-volta"></em></button>${MW && MW !== seg ? '<button class="sm" data-mw="">Hoje</button>' : ''}<button class="sm" data-mw="7" aria-label="Próxima semana"><em class="i i-vai"></em></button></span>` : '<a href="#" id="mCro">Abrir cronograma</a>';
  const titSem = `${fmtD(segV).slice(0, 5)} a ${fmtD(sexV).slice(0, 5)}`;
  // etapas da pessoa que ainda estão no prazo (as atrasadas e as que vencem logo já aparecem em Precisa de atenção)
  const minhasTar = perm().tar ? tarefas().filter(r => r.dados.status === 'Em andamento').map(r => ({ r, a: etapasTar(r).find(x => !x.fim) })).filter(x => x.a && meuEt(x.r, x.a.k) && !tarM.some(y => y.r.id === x.r.id && y.k === x.a.k)).sort((x, y) => x.a.prazo.localeCompare(y.a.prazo)) : [];
  /* serviços: quem está escalado vê os seus; administrador e secretária veem todos os próximos */
  const gServ = veGestao(), servM = servicos().filter(r => (gServ || estouNo(r.dados)) && stServ(r.dados) === 'Previsto' && fimServ(r.dados) >= addDias(h, -60) && r.dados.data <= addDias(h, gServ ? 7 : 30));
  const hr = new Date().getHours();
  $('#view').innerHTML = `
   <div class="cab"><div><small>${(t => t[0].toUpperCase() + t.slice(1))(new Date(h + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }))}</small><h1>${hr < 12 ? 'Bom dia' : hr < 18 ? 'Boa tarde' : 'Boa noite'}, ${esc(String(S.user.nome).split(' ')[0])}</h1></div></div>
   ${isAdm() && S.versaoServ && S.versaoServ < VERSAO_SERVIDOR ? `<div class="erro"><b>O servidor (Apps Script) está desatualizado</b> – versão ${S.versaoServ}, o portal precisa da ${VERSAO_SERVIDOR}. Cole o Código.gs mais recente do GitHub e faça Implantar › Gerenciar implantações › Nova versão. Até lá, os dados das novidades não são gravados.</div>` : ''}
   ${isAdm() && pendUsr() ? `<div class="aviso">${pendUsr()} cadastro(s) aguardando sua aprovação. <a href="#" id="lUsr">Ver</a></div>` : ''}
   ${isAdm() && S.backup && sitBk()[0] !== 's-ok' ? `<div class="aviso"><b>${sitBk()[1]}.</b> ${sitBk()[2]}</div>` : ''}
   ${S.fila.some(f => f.erro) ? '<div class="erro">Há alterações que não puderam ser enviadas. <a href="#" id="lPend">Ver detalhes</a></div>' : ''}
   ${avisos.length ? `<div class="mural av"><em class="i i-aviso"></em><div>${avisos.map(r => `<div><b>${esc(SEMANA[difDias(seg, r.dados.data)] || fmtD(r.dados.data))}:</b> ${esc(r.dados.obs || r.dados.local)}</div>`).join('')}</div></div>` : ''}
   ${meusHoje.length ? `<div class="sec"><h2>Sua agenda de hoje</h2><div style="padding:4px 20px 8px">${meusHoje.map(r => { const d = r.dados; if (ehFolga(d)) return `<div class="hoje"><div><span class="tag s-na">${esc(d.turno)}</span> <b>${rotSV(d)}</b>${d.hora ? ' · ' + esc(d.hora) : ''}${d.obs ? `<br><span class="hint">${esc(d.obs)}</span>` : ''}</div></div>`; return `<div class="hoje">
     <div><b style="font-size:16px">${esc(ondeVisita(d))}</b><br><span class="hint">${esc([d.turno, d.hora, ...ativPrev(d)].filter(Boolean).join(' · '))}${d.obs ? ' — ' + esc(d.obs) : ''}</span>${podePend() ? (d.empresas || []).map(id => { const n = pendencias(id).length; return n ? `<br><span class="tag s-ab" style="margin-top:6px">${n} pendência(s) em ${esc(nomeEmp(empresa(id)))}</span>` : ''; }).join('') : ''}${resumoConf(d) ? `<br><span class="tag ${d.status === 'Não realizada' ? 's-nc' : 's-ok'}" style="white-space:normal;margin-top:6px">${esc(resumoConf(d))}</span>` : ''}</div>
     <div class="cbtns">${(d.empresas || []).map(id => `<button class="pri" data-abre="${esc(id)}">Abrir ${esc(nomeEmp(empresa(id)))}</button>`).join(' ')} <button data-cf="${esc(r.id)}">${d.status && d.status !== 'Prevista' ? 'Alterar confirmação' : 'Confirmar visita'}</button></div></div>`; }).join('')}</div></div>` : ''}
   <section class="bloco"><h2>Precisa de atenção</h2><p class="hint" style="margin:-4px 0 10px">Só o que depende de você e os documentos vencidos. O restante está na página de cada empresa.</p><div class="aten">${atencao || `<p class="ok">Nada depende de você agora e nenhum documento está vencido.</p>`}</div></section>
   ${servM.length ? `<div class="sec"><h2>${gServ ? 'Serviços · próximos 7 dias' : 'Seus serviços programados'}</h2>${tab(servM.map(r => `<tr class="cl" data-sv="${esc(r.id)}"><td><b>${esc(nomeEmp(empresa(r.dados.empresa)))}</b><br><span class="hint">${esc(nomeServ(r.dados))} · ${esc(quandoServ(r.dados))}${r.dados.local ? ' · ' + esc(r.dados.local) : ''} · ${esc(equipeServ(r.dados))}</span></td><td>${tagServ(r.dados)}</td></tr>`).join(''))}</div>` : ''}
   ${minhasTar.length ? `<div class="sec"><h2>Suas etapas em processos</h2>${tab(minhasTar.map(({ r, a }) => `<tr class="cl" data-tar="${esc(r.id)}" data-tk="${esc(a.k)}"><td><b>${esc(nomeEmp(empresa(r.empresa)))}</b><br><span class="hint">${esc(modTar(r.dados).nome)} · ${esc(a.nome)}</span></td><td><span class="tag s-na">${txtPrazo(a.falta)}</span></td></tr>`).join(''))}</div>` : ''}
   <div class="sec"><h2>Próximos vencimentos</h2>${proxT.length ? tab(proxT.join('')) : `<p class="hint" style="padding:4px 20px 16px;margin:0">Nada vence nos próximos ${DIAS_AVISO} dias (CIPA: ${DIAS_CIPA} dias).</p>`}</div>
   ${solM.length ? `<div class="sec"><h2>Suas solicitações</h2>${tab(solM.map(linhaSol).join(''))}</div>` : ''}
   ${cProx.length ? `<div class="sec"><h2>CIPA · próximos prazos</h2>${tab(cProx.map(linhaCipa).join(''))}</div>` : ''}
   ${idsSem.length ? `<section class="bloco so-desk"><div class="btit"><h2>${ehTec() ? 'Seu cronograma de visitas · ' : 'Cronograma de visita técnica · '}${titSem}</h2>${navSem}</div>${ehTec() ? '<p class="hint" style="margin:-4px 0 10px">Toque na sua visita para informar se foi realizada.</p>' : ''}
    <div class="semanaw"><table class="semana ${ehTec() ? 'so1' : ''}"><thead><tr>${ehTec() ? '' : '<th scope="col">Técnica</th>'}${diasSem.map(d => `<th scope="col" class="${d.iso === h ? 'hj' : ''}">${d.n} ${d.iso.slice(8)}${d.iso === h ? ' · hoje' : ''}</th>`).join('')}</tr></thead><tbody>
    ${idsSem.map(id => `<tr>${ehTec() ? '' : `<th scope="row"><i class="pto" style="background:${corTec(id)}"></i>${esc(String(nomeUsr(id)).split(' ')[0])}</th>`}${diasSem.map(d => `<td class="${d.iso === h ? 'hj' : ''}">${celSem(id, d.iso) || (ehTec() ? '<span class="hint">Sem visita</span>' : '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>` : ''}
   ${ehTec() ? `<section class="bloco so-cel"><div class="btit"><h2>Seu cronograma de visitas · ${titSem}</h2>${navSem}</div><div class="sec" style="margin:0"><div style="padding:4px 20px 8px">${diasSem.map(d => { const l = semV.filter(r => r.dados.tecnico === S.user.id && r.dados.data === d.iso); return `<div class="dia ${d.iso === h ? 'hj' : ''}"><b>${d.n} ${d.iso.slice(8)}${d.iso === h ? ' · hoje' : ''}</b>${l.map(r => { const x = r.dados; return ehFolga(x) ? `<div class="hint">${esc([rotSV(x), ...(x.tipo === 'folga' ? [] : [x.turno, x.hora, x.obs])].filter(Boolean).join(' · '))}</div>` : `<div class="vcel" data-v="${esc(r.id)}"><div>${esc(ondeVisita(x))}<small>${esc([x.turno, x.hora, ...ativPrev(x)].filter(Boolean).join(' · '))}</small></div>${x.status && x.status !== 'Prevista' ? sitV(x) : x.data <= h ? '<span class="tag s-ab">Confirmar</span>' : ''}</div>`; }).join('') || '<div class="hint">Sem visita</div>'}</div>`; }).join('')}</div></div></section>` : ''}`;
  $$('#view [data-msg]').forEach(t => t.onclick = () => mensagens(t.dataset.msg));
  $$('#view [data-trm]').forEach(t => t.onclick = () => { TRV.emp = ''; TRV.aba = 'turma'; TRV.id = ''; TRV.ir = t.dataset.tk; trVer(t.dataset.trm); });
  $$('#view [data-tre]').forEach(t => t.onclick = async () => { await escolher(t.dataset.tre, true); trTela(t.dataset.tre, 'val'); });
  $$('#view [data-rm]').forEach(t => t.onclick = async () => { await escolher(t.dataset.re, true); rioForm('', t.dataset.rm); });
  $$('#view [data-tar]').forEach(t => t.onclick = () => { TABERTA = { id: t.dataset.tar, k: t.dataset.tk }; tarVer(t.dataset.tar); });
  $$('#view [data-sol]').forEach(t => t.onclick = () => solDet(S.registros.find(r => r.id === t.dataset.sol)));
  $$('#view [data-int]').forEach(t => t.onclick = () => internoForm(t.dataset.int, null, mural));
  $$('[data-mw]').forEach(b => b.onclick = () => { const y = window.scrollY; MW = b.dataset.mw ? addDias(MW || semanaV(), +b.dataset.mw) : ''; mural(); window.scrollTo(0, y); });
  $$('#view [data-sv]').forEach(t => t.onclick = () => abrirServ(S.registros.find(r => r.id === t.dataset.sv)));
  if ($('#mCro')) $('#mCro').onclick = e => { e.preventDefault(); CW = semanaV(); cronograma(); };
  if ($('#lUsr')) $('#lUsr').onclick = e => { e.preventDefault(); abrirUsuarios(); };
  if ($('#lPend')) $('#lPend').onclick = e => { e.preventDefault(); telaSync(); };
  $$('[data-abre]').forEach(b => b.onclick = () => escolher(b.dataset.abre));
  $$('[data-mac]').forEach(b => b.onclick = () => acaoPend(minhasAc[+b.dataset.mac].ac, mural));
  $$('#view [data-v]').forEach(b => b.onclick = () => abrirVisita(S.registros.find(r => r.id === b.dataset.v)));
  $$('#view [data-cf]').forEach(b => b.onclick = () => confirmarVisita(S.registros.find(r => r.id === b.dataset.cf)));
  $$('#view [data-emp]').forEach(tr => tr.onclick = async e => { e.preventDefault(); await escolher(tr.dataset.emp, true); tr.dataset.go === 'val' ? validades() : tr.dataset.go === 'cipa' ? cipaLista() : tr.dataset.go === 'dds' ? ddsLista() : plano(); });
  window.scrollTo(0, 0);
}
/* Exclui o cronograma cadastrado. O servidor guarda uma cópia do banco antes e marca tudo de uma vez. */
const servidorVelho = () => S.versaoServ && S.versaoServ < VERSAO_SERVIDOR;
function limpaCrono() {
  if (!navigator.onLine) return toast('Para limpar o cronograma é preciso estar conectado.');
  if (servidorVelho()) return toast('Atualize antes o servidor (Código.gs, versão ' + VERSAO_SERVIDOR + ').', 6000);
  const l = agenda(), conf = l.filter(r => r.dados.status && r.dados.status !== 'Prevista').length, sol = solTodas().filter(r => r.dados.status === 'Alocada' && visitaSol(r)).length;
  const comH = S.empresas.filter(e => e.histVisitas).length, a = hoje(), ini0 = a.slice(5, 7) === '12' ? (+a.slice(0, 4) + 1) + '-01-01' : a;
  if (!l.length && !comH) return toast('O cronograma e o histórico de visitas já estão vazios.');
  dialogo(`<h3 style="margin-top:0">Limpar cronograma de visita técnica</h3>${l.length ? '' : '<p class="hint">O cronograma já está vazio.</p>'}<div ${l.length ? '' : 'hidden'} class="opts" style="flex-direction:column;align-items:stretch"><label><input type="radio" name="lC" value="tudo" checked>Todo o cronograma: ${l.length} lançamento(s)</label>${conf && conf < l.length ? `<label><input type="radio" name="lC" value="previstas">Só o que não foi confirmado: ${l.length - conf} lançamento(s)</label>` : ''}</div>
   ${conf ? `<div class="aviso" style="margin:14px 0 0">Há <b>${conf} visita(s) já confirmada(s)</b>. Ao apagar tudo, elas também saem do controle de visitas.</div>` : ''}${sol ? `<p class="hint">${sol} solicitação(ões) já alocada(s) podem voltar para a fila de pedidos.</p>` : ''}
   ${comH ? `<div class="opts" style="margin-top:14px"><label><input type="checkbox" id="lH" checked>Apagar também as últimas visitas trazidas da planilha (${comH} empresas)</label></div>` : ''}
   <div class="f" style="margin-top:14px"><label for="lI">Começar a contar as visitas em</label><input type="date" id="lI" value="${ini0}"><p class="hint" style="margin:6px 0 0">Antes dessa data, nenhuma empresa aparece como atrasada.</p></div>
   <p class="hint">Vale para todas as técnicas e todos os aparelhos. Empresas, tipos e frequências continuam. Antes de apagar, uma cópia do banco vai para Portal ROMSEG › Backups.</p>
   <div class="f"><label for="lT">Para confirmar, digite LIMPAR</label><input id="lT" autocomplete="off"></div><div class="dlgbar"><button id="lF">Cancelar</button><button class="dan" id="lO">Limpar</button></div>`, fim => {
    $('#lF').onclick = () => fim();
    $('#lO').onclick = async () => {
      if ($('#lT').value.trim().toUpperCase() !== 'LIMPAR') return toast('Digite LIMPAR para confirmar.');
      const modo = $('input[name=lC]:checked').value, hist = !!($('#lH') && $('#lH').checked), ini = $('#lI').value; if (!ini) return toast('Informe a data de início.'); fim(); busy(true, 'Enviando o que está pendente…');
      try { await sincronizar(); await esperarSync(); } finally { busy(false); }
      if (S.fila.length) return toast('Há alterações que ainda não foram enviadas. Resolva em Sincronização e tente de novo.', 6000);
      let n; try { n = await call('Guardando a cópia e limpando…', 'limparCronograma', S.token, modo, hist, ini); } catch (e) { return; }
      await sincronizar(); await esperarSync(); toast(`Pronto: ${n.agenda} lançamento(s) do cronograma e as últimas visitas de ${n.hist} empresa(s) apagados.`, 6000); administracao();
    };
  });
}
/* situação do backup noturno: [cor, etiqueta, explicação]. Só vale a que veio do servidor nesta abertura: nada fica guardado no aparelho, para não alarmar com data antiga */
function sitBk() {
  if (!S.backup) return ['', '', 'A situação do backup aparece depois de sincronizar.'];
  const b = S.backup || {}, em = b.em ? new Date(b.em).toLocaleString('pt-BR') : '';
  if (!b.ativo) return ['s-ab', 'Backup não programado', 'No editor do Apps Script, execute a função <b>ativarBackup</b> uma vez. Ele passa a rodar todas as noites, entre 22h e 6h.'];
  if (b.erro) return ['s-nc', 'Backup com erro', esc(b.erro) + (em ? ` · última cópia em ${em}` : '')];
  if (Date.now() - Date.parse(b.em || 0) > 2 * 864e5) return ['s-nc', 'Backup atrasado', em ? `Última cópia em ${em}. Execute <b>ativarBackup</b> de novo no Apps Script.` : 'Nenhuma cópia ainda.'];
  return ['s-ok', 'Backup em dia', `Roda todas as noites, entre 22h e 6h. Última cópia: ${em}, no Drive, em Portal ROMSEG › Backups. Fotos e documentos: ${+b.fotos ? esc(b.fotos) + ' aguardando cópia' : 'todos copiados'}.`];
}
/* Relatórios gerais da Romseg (administrador), um botão por relatório, em ordem alfabética */
/* Empresa Teste: passa o que está com as técnicas e a secretária para o técnico teste (administrador). Mostra antes o que muda e o que continua aparecendo */
/* pendências das técnicas e da secretária nas outras empresas, por pessoa: só para conferir; tocar abre a empresa */
function htmlPendEq() {
  const eq = S.usuarios.filter(u => u.ativo === 'Sim' && (u.perfil === 'Técnico' || u.perfil === 'Secretária')).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), todas = S.empresas.filter(e => !ehTeste(e.id)).flatMap(e => pendencias(e.id).map(x => Object.assign({ emp: e.id }, x)));
  const l = eq.map(u => [u, todas.filter(x => x.quemId === u.id)]).filter(x => x[1].length);
  return `<div class="sec"><h2>Em aberto com a equipe nas outras empresas</h2><div style="padding:0 20px 16px"><p class="hint">Só para conferir: nada daqui é alterado. Toque na linha para abrir as pendências da empresa.</p>${l.length ? l.map(([u, ps]) => `<div class="grp">${esc(u.nome)} · ${ps.length}</div><table class="list"><tbody>${ps.map(x => `<tr class="cl" data-pq="${esc(x.emp)}"><td><b>${esc(nomeEmp(empresa(x.emp)))}</b><br><span class="hint">${esc(x.txt)}</span></td><td>${tagPend(x)}</td></tr>`).join('')}</tbody></table>`).join('') : '<p style="margin:0">Nenhuma pendência com as técnicas nem com a secretária nas outras empresas.</p>'}</div></div>`;
}
async function telaTeste() {
  if (!isAdm()) return mural(); if (!navigator.onLine) return toast('É preciso estar conectado.');
  if (servidorVelho()) return toast('Atualize antes o servidor (Código.gs, versão ' + VERSAO_SERVIDOR + ').', 6000);
  const es = S.empresas.filter(e => ehTeste(e.id)), ts = tecnicos().slice().sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')), sug = ts.find(u => /^tecnico( teste)?$/.test(norm(u.nome).trim())) || ts.find(u => norm(u.login || '').trim() === 'tecnico') || {};
  if (!es.length) return toast('Não há empresa com o nome começando por “Empresa Teste”.', 5000); if (!ts.length) return toast('Não há técnico ativo.');
  VIEW = null; menu('ajuste');
  $('#view').innerHTML = topo('Preparar a Empresa Teste') + `<div class="sec"><h2>Passar tudo para o técnico teste</h2><div style="padding:0 20px 18px"><p class="hint">O que está com as técnicas ou com a secretária nesta empresa passa para o técnico escolhido. O que está com administrador não muda. As outras empresas não são alteradas.</p>
    <div class="in2"><div class="f"><label for="zE">Empresa</label><select id="zE">${es.map(e => `<option value="${esc(e.id)}">${esc(nomeEmp(e))}</option>`).join('')}</select></div><div class="f"><label for="zT">Passar para</label><select id="zT"><option value="">Escolha</option>${ts.map(u => `<option value="${esc(u.id)}" ${u.id === sug.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select></div></div>
    <div class="cbtns" style="margin-top:14px"><button class="pri" id="zV">Ver o que vai mudar</button></div><div id="zR" style="margin-top:16px"></div></div></div>${htmlPendEq()}`;
  $$('[data-pq]').forEach(t => t.onclick = async () => { const id = t.dataset.pq; HQE = id; await escolher(id, true); HQ = 'pend'; HQE = id; home(); });
  ligaVolta(administracao); const limpa = () => { $('#zR').innerHTML = ''; }; $('#zE').onchange = $('#zT').onchange = limpa;
  const prepara = async () => { busy(true, 'Enviando o que está pendente…'); try { await sincronizar(); await esperarSync(); } finally { busy(false); } if (S.fila.length) { toast('Há alterações que ainda não foram enviadas. Resolva em Sincronização e tente de novo.', 6000); return false; } return true; };
  const sobra = id => { const a = alertasValidade().filter(x => x.empresa === id && x.st === 'vencido').length, b = validTr(id).filter(x => stTr(x)[2] === 0).length, c = trRegs('turma', id).filter(r => { const t = acaoTr(r); return t && t.aviso; }).length, d = campPend(id, 7).filter(x => x.s[2] === 'atr' || !empresa(id).tecnicoResp).length, t = tarefas().filter(r => r.empresa === id && r.dados.status === 'Em andamento' && r.dados.psi && !(r.dados.etapas.psico || {}).fim).length;
    return [a && `${a} documento(s) vencido(s): aparecem para toda a equipe`, b && `${b} treinamento(s) vencido(s): aparecem para a secretária`, c && `${c} turma(s) para providenciar: aparecem para a secretária`, d && `${d} campanha(s) atrasada(s): aparecem para a secretária`, t && `${t} questionário(s) psicossocial(is) aberto(s): aparecem para a secretária até encerrar`].filter(Boolean); };
  $('#zV').onclick = async () => { const emp = $('#zE').value, para = $('#zT').value; if (!para) return toast('Escolha para quem passar.'); if (!(await prepara())) return;
    let r; try { r = await call('Conferindo…', 'passarTeste', S.token, emp, para, false); } catch (e) { return; }
    const sb = sobra(emp);
    $('#zR').innerHTML = (r.total ? `<p><b>${r.total} ${r.total === 1 ? 'item passa' : 'itens passam'} para ${esc(r.para)}:</b></p>${tab2(r.itens)}` : `<p><b>Nada para passar.</b> Nenhum item desta empresa está com as técnicas ou com a secretária.</p>`) + (r.mistas ? `<div class="aviso">${r.mistas} visita(s) incluem também outra empresa e não mudam. Ajuste direto no cronograma.</div>` : '') + (sb.length ? `<div class="aviso"><b>Continuam aparecendo no mural, porque não têm um responsável:</b><ul style="margin:6px 0 0;padding-left:20px">${sb.map(x => `<li>${x}</li>`).join('')}</ul>Para não aparecerem, atualize ou exclua na página da Empresa Teste.</div>` : '') + (r.total ? '<div class="cbtns" style="margin-top:14px"><button class="pri" id="zO">Passar agora</button></div><p class="hint" style="margin-top:8px">Antes de mudar, uma cópia do banco vai para Portal ROMSEG › Backups.</p>' : '');
    if ($('#zO')) $('#zO').onclick = async () => { $('#zO').disabled = true; if (!(await prepara())) return; let k; try { k = await call('Guardando a cópia e passando…', 'passarTeste', S.token, emp, para, true); } catch (e) { if ($('#zO')) $('#zO').disabled = false; return; } await sincronizar(); await esperarSync(); toast(`Pronto: ${k.total} ${k.total === 1 ? 'item passou' : 'itens passaram'} para ${k.para}.`, 6000); if ($('#zV')) $('#zV').click(); }; };
  window.scrollTo(0, 0);
}
const tab2 = l => `<table class="list"><tbody>${l.map(([a, b]) => `<tr><td>${esc(a)}</td><td style="text-align:right;width:80px"><b>${b}</b></td></tr>`).join('')}</tbody></table>`;
function relIndicadores() {
  if (!isAdm()) return mural();
  VIEW = relIndicadores; menu('ajuste');
  const L = [['Relatório de visitas', 'O que foi feito, o que não foi realizado e o motivo. Filtro por empresa, técnica e período', 'cal', () => relatorioVisitas()]].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
  $('#view').innerHTML = topo('Relatórios de indicadores') + `<div class="tiles">${L.map((x, i) => `<button class="tile adm" data-rl="${i}"><div class="ic"><em class="i i-${x[2]}"></em></div><div><b>${x[0]}</b><span>${x[1]}</span></div></button>`).join('')}</div>`;
  ligaVolta(administracao); $$('[data-rl]').forEach(b => b.onclick = () => L[+b.dataset.rl][3]()); window.scrollTo(0, 0);
}
function administracao() {
  if (!isAdm()) return mural();
  VIEW = administracao; menu('ajuste');
  $('#view').innerHTML = '<div class="cab"><h1>Administração</h1></div>' + `<div class="tiles">
   <button class="tile adm" data-a="cfg"><div class="ic"><em class="i i-ajuste"></em></div><div><b>Configurações do RIO</b><span>Documento de referência e revisão</span></div></button>
   <button class="tile adm" data-a="docs"><div class="ic"><em class="i i-cal"></em></div><div><b>Documentos e prazos</b><span>Lista do controle de validades</span></div></button>
   <button class="tile adm" data-a="imp"><div class="ic"><em class="i i-empresa"></em></div><div><b>Importar empresas</b><span>Planilha de cadastro (.xlsx)</span></div></button>
   <button class="tile adm" data-a="cro"><div class="ic"><em class="i i-cal"></em></div><div><b>Limpar cronograma e últimas visitas</b><span>Para recomeçar o controle de visitas do zero</span></div></button>
   <button class="tile adm" data-a="tst"><div class="ic"><em class="i i-troca"></em></div><div><b>Preparar a Empresa Teste</b><span>Passar as pendências de teste para o técnico teste</span></div></button>
   <button class="tile adm" data-a="rel"><div class="ic"><em class="i i-graf"></em></div><div><b>Relatórios de indicadores</b><span>Visitas por empresa, técnica e período</span></div></button>
   <button class="tile adm" data-a="usr"><div class="ic"><em class="i i-user"></em></div><div><b>Usuários e perfis</b><span>Acessos, aprovações e senhas</span></div>${pendUsr() ? `<i class="badge">${pendUsr()}</i>` : ''}</button></div>
   <p class="hint" style="margin-top:18px">${sitBk()[0] ? `<span class="tag ${sitBk()[0]}">${sitBk()[1]}</span> ` : ''}${sitBk()[2]}</p>`;
  ligaVolta(mural);
  const A = { usr: abrirUsuarios, docs: docsConfig, cfg: cfgRio, cro: limpaCrono, imp: telaImportar, vis: telaImportarVisitas, rel: relIndicadores, tst: telaTeste };
  $$('[data-a]').forEach(b => b.onclick = () => A[b.dataset.a]());
}

/* ===================== SINCRONIZAÇÃO (tela) ===================== */
async function telaSync() {
  VIEW = telaSync; menu('mais');
  const confl = (await kv.get('conflitos')) || [];
  const fila = S.fila, nEmp = S.empresas.length, nReg = S.registros.length;
  $('#view').innerHTML = topo('Sincronização') + `
   <div class="cards"><div class="card"><b>${fila.length}</b><span>A enviar</span></div><div class="card"><b>${nReg}</b><span>Registros no aparelho</span></div><div class="card"><b>${nEmp}</b><span>Empresas no aparelho</span></div></div>
   <p>${navigator.onLine ? 'Conectado' : 'Sem internet'} · Última sincronização: <b>${S.sync.ultima ? new Date(S.sync.ultima).toLocaleString('pt-BR') : 'nunca'}</b></p>
   ${S.sync.erro ? `<div class="erro">Último erro: ${esc(S.sync.erro)}</div>` : ''}
   <div class="toolbar"><button class="pri" id="bS"><em class="i i-sync"></em> Sincronizar agora</button></div>
   ${fila.length ? `<div class="grp">Aguardando envio</div><table class="list"><tbody>${fila.map(f => {
      const r = f.tipo === 'registro' ? f.obj : S.registros.find(x => x.id === (f.tipo === 'midia' ? f.registro : f.id));
      return `<tr><td>${esc(f.tipo === 'midia' ? (f.mime === 'image/png' ? 'Assinatura' : f.mime === 'application/pdf' ? 'Arquivo' : 'Foto') : f.tipo === 'excluir' ? 'Exclusão' : (MODS.find(m => m.id === (r || {}).modulo) || {}).nome || f.tipo)}<br><span class="hint">${esc(nomeEmp(empresa((r || {}).empresa)))} · ${new Date(f.quando).toLocaleString('pt-BR')}</span></td>
       <td>${esc(tituloReg(r))}${f.erro ? `<div class="late">${esc(f.erro)}</div>` : ''}</td><td>${f.erro ? `<button class="sm" data-re="${f.opId}">Tentar de novo</button> <button class="sm dan" data-dc="${f.opId}">Descartar</button>` : '<em class="i i-relogio"></em>'}</td></tr>`; }).join('')}</tbody></table>` : ''}
   ${confl.length ? `<div class="grp">Conflitos de edição</div><p class="hint">Estes registros foram alterados por outra pessoa enquanto você editava. Ficou valendo a versão do servidor; sua versão está abaixo para você conferir e refazer o que for preciso.</p>
    <table class="list"><tbody>${confl.slice().reverse().map((c, i) => `<tr><td>${new Date(c.quando).toLocaleString('pt-BR')}<br><span class="hint">${esc(nomeEmp(empresa(c.empresa)))}</span></td><td><b>${esc(c.titulo)}</b><br><span class="hint">Alterado no servidor por ${esc(c.servidor.atualizadoPor)}</span><details><summary>Minha versão</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(c.meu, null, 1))}</pre></details></td></tr>`).join('')}</tbody></table>
    <div class="toolbar" style="margin-top:8px"><button id="bLc">Limpar lista de conflitos</button></div>` : ''}
   <div class="grp">Aparelho</div>
   <div class="toolbar"><button id="bInst" ${window.__instalar ? '' : 'hidden'}><em class="i i-baixa"></em> Instalar o app neste aparelho</button><button class="dan" id="bZera">Apagar dados deste aparelho</button></div>
   <p class="hint">Versão do app: ${VERSAO_APP}</p>`;
  ligaVolta(mural);
  $('#bS').onclick = async () => { await sincronizar(true); if (S.sync.erro) toast(S.sync.erro, 5000); else if (navigator.onLine) toast('Sincronizado'); telaSync(); };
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
const senhaBoa = s => s.length >= 8 && /[A-Za-zÀ-ú]/.test(s) && /\d/.test(s);
function trocarSenha(atual) {
  atual = typeof atual === 'string' ? atual : '';   // veio do login com senha fraca: não pede de novo a que acabou de digitar
  if (!navigator.onLine) return toast('Para trocar a senha é preciso estar conectado.');
  dialogo(`<h3 style="margin-top:0">${atual ? 'Crie uma senha mais forte' : 'Trocar minha senha'}</h3>
   <p class="hint">${atual ? 'A sua senha atual é fácil de adivinhar. ' : ''}Use 8 ou mais caracteres, com letras e números. Os outros aparelhos em que você entrou serão desconectados.</p>
   <div class="f" style="margin-bottom:10px" ${atual ? 'hidden' : ''}><label>Senha atual</label><input type="password" id="pA" autocomplete="current-password"></div>
   <div class="f" style="margin-bottom:10px"><label>Nova senha</label><input type="password" id="pN" autocomplete="new-password"></div>
   <div class="f"><label>Repita a nova senha</label><input type="password" id="pR" autocomplete="new-password"></div>
   <div class="dlgbar"><button id="pC">${atual ? 'Agora não' : 'Cancelar'}</button><button class="pri" id="pS">Salvar</button></div>`, fim => {
    $('#pC').onclick = () => fim();
    $('#pS').onclick = async () => {
      if ($('#pN').value !== $('#pR').value) return toast('As senhas não conferem.'); if (!senhaBoa($('#pN').value)) return toast('Use 8 ou mais caracteres, com letras e números.', 5000);
      try { await call('Salvando…', 'trocarSenha', S.token, atual || $('#pA').value, $('#pN').value); } catch (e) { return; }
      fim(); toast('Senha alterada. Os outros aparelhos foram desconectados.', 5000);
    };
  });
}

/* ===================== ADMINISTRAÇÃO: USUÁRIOS ===================== */
const PERFIS = ['Administrador', 'Técnico', 'Secretária', 'Cliente'];
const abrirUsuarios = () => { usuarios(); sincronizar(); };   // abre e já busca pedidos novos
const pendUsr = () => S.usuarios.filter(u => u.ativo === 'Pendente').length;
function usuarios(u) {
  if (!isAdm()) return mural();
  VIEW = () => usuarios(); u = u || {}; menu('ajuste');
  const lista = S.usuarios.filter(x => x.ativo !== 'Pendente' && x.ativo !== 'Recusado').sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const pend = S.usuarios.filter(x => x.ativo === 'Pendente');
  $('#view').innerHTML = topo('Usuários e perfis') + `
   ${navigator.onLine ? '' : '<div class="aviso">Sem internet: o cadastro de usuários só funciona conectado.</div>'}
   ${pend.length ? `<div class="sec"><h2>Aguardando aprovação</h2><div style="padding:6px 14px">${pend.map(x => `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid #e6ecea">
     <div style="flex:1;min-width:180px"><b>${esc(x.nome)}</b><br><span class="hint">usuário: ${esc(x.login)}${x.email ? ' · ' + esc(x.email) : ''}</span></div>
     <select data-pf="${esc(x.id)}" style="width:auto">${PERFIS.map(p => `<option ${p === 'Técnico' ? 'selected' : ''}>${p}</option>`).join('')}</select>
     <button class="pri sm" data-ap="${esc(x.id)}">Aprovar</button><button class="dan sm" data-rc="${esc(x.id)}">Recusar</button></div>`).join('')}</div></div>` : ''}
   <form id="fU"><div class="sec"><h2>${u.id ? 'Editar usuário' : 'Novo usuário'}</h2><div class="in">
    <div class="f c6"><label>Nome</label><input name="nome" required value="${esc(u.nome)}"></div>
    <div class="f c6"><label>Usuário (para entrar no portal)</label><input name="login" required autocapitalize="none" value="${esc(u.login)}" placeholder="Ex.: romel ou maria.silva"></div>
    <div class="f c12"><label>E-mail (opcional)</label><input name="email" type="email" value="${esc(u.email)}"></div>
    <div class="f c4"><label>Perfil</label><select name="perfil" id="uP">${PERFIS.map(p => `<option ${(u.perfil || 'Técnico') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="f c4"><label>Ativo</label><select name="ativo">${(u.ativo === 'Pendente' ? ['Pendente', 'Sim', 'Não'] : ['Sim', 'Não']).map(p => `<option ${(u.ativo || 'Sim') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="f c4"><label>${u.id ? 'Nova senha (deixe em branco para manter)' : 'Senha provisória (8 ou mais, com letras e números)'}</label><input name="senha" type="text" autocomplete="off" ${u.id ? '' : 'required'}></div>
    <div class="c12" id="uE" hidden><label class="lbl">Empresa(s) que este cliente acessa *</label><div id="uEl"></div><input id="uEq" placeholder="Buscar empresa para incluir…" autocomplete="off" aria-label="Buscar empresa"><div id="uEr"></div></div>
    <div class="c12" style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">${u.id && u.id !== S.user.id ? '<button type="button" class="dan" id="uZ">Desconectar e limpar aparelhos</button><div style="flex:1"></div>' : ''}${u.id ? '<button type="button" id="uN">Cancelar edição</button>' : ''}<button class="pri">Salvar</button></div>
   </div></div></form>

   <table class="list"><thead><tr><th>Nome</th><th>Usuário</th><th>Perfil</th><th>Ativo</th></tr></thead><tbody>
   ${lista.map(x => `<tr class="cl" data-id="${esc(x.id)}"><td><b>${esc(x.nome)}</b></td><td>${esc(x.login)}</td><td>${esc(x.perfil)}${x.perfil === 'Cliente' ? `<br><span class="hint">${esc((x.empresas || []).map(i => nomeEmp(empresa(i))).join(', '))}</span>` : ''}</td><td><span class="tag ${x.ativo === 'Sim' ? 's-ok' : 's-na'}">${esc(x.ativo)}</span></td></tr>`).join('')}
   </tbody></table>`;
  ligaVolta(administracao);
  if ($('#uN')) $('#uN').onclick = () => usuarios();
  if ($('#uZ')) $('#uZ').onclick = async () => { if (!(await confirma(`Use em caso de celular perdido ou saída da equipe. Todos os aparelhos de ${u.nome} saem do portal e apagam os dados na próxima vez que se conectarem, inclusive o que ainda não foi enviado. Se foi perda ou roubo, defina também uma senha nova. Continuar?`, 'Desconectar'))) return; let n; try { n = await call('Desconectando…', 'encerrarAcessos', S.token, u.id); } catch (e) { return; } toast(n ? `${n} acesso(s) encerrado(s)` : 'Não havia aparelho conectado', 5000); };
  const emps = (u.empresas || []).slice(), pinta = () => {
    $('#uE').hidden = $('#uP').value !== 'Cliente';
    $('#uEl').innerHTML = emps.map((id, i) => `<span class="chip">${esc(nomeEmp(empresa(id)))} <a href="#" data-x="${i}" aria-label="Remover">✕</a></span>`).join('');
    $$('#uEl [data-x]').forEach(a => a.onclick = e => { e.preventDefault(); emps.splice(+a.dataset.x, 1); pinta(); });
  };
  buscaEmpresa('#uEq', '#uEr', id => { if (!emps.includes(id)) emps.push(id); pinta(); }); $('#uP').onchange = pinta; pinta();
  $$('[data-ap]').forEach(b => b.onclick = async () => {
    const x = S.usuarios.find(y => y.id === b.dataset.ap), pf = $(`[data-pf="${b.dataset.ap}"]`).value;
    if (pf === 'Cliente') { usuarios(Object.assign({}, x, { perfil: 'Cliente', ativo: 'Sim' })); $('#uEq').scrollIntoView({ block: 'center' }); $('#uEq').focus(); return toast('Escolha a empresa deste cliente e clique em Salvar para aprovar.', 6000); }
    let r; try { r = await call('Aprovando…', 'salvarUsuario', S.token, { id: x.id, nome: x.nome, login: x.login, email: x.email, perfil: pf, ativo: 'Sim' }); } catch (e) { return; }
    await DB.put('usuarios', r); await carregarMemoria(); toast(`${x.nome} aprovado(a) como ${pf}`); usuarios();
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
    const d = Object.fromEntries(new FormData(e.target)); d.id = u.id || ''; d.empresas = emps;
    if (d.perfil === 'Cliente' && !emps.length) return toast('Escolha a empresa do cliente.');
    let r; try { r = await call('Salvando…', 'salvarUsuario', S.token, d); } catch (x) { return; }
    await DB.put('usuarios', r); await carregarMemoria(); toast('Usuário salvo'); usuarios();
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
    const s = document.createElement('script'); s.src = 'lib/xlsx.full.min.js';   // guardado no próprio portal: funciona sem internet e não depende de outro site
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
      toast(`Importação concluída: ${novas} novas, ${alt} atualizadas`, 5000);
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
  S.versaoServ = (await kv.get('versaoServ')) || S.versaoServ;   // sem internet, vale a última versão do servidor que este aparelho viu
  await abreConv(); S.cfg = (await kv.get('cfg')) || {}; S.psi = (await kv.get('psi')) || {};
  await carregarMemoria(); await lerRasc(); status();
  $$('[data-sync]').forEach(b => b.onclick = () => S.token ? sairTela(telaSync) : null);
  $('#bSair').onclick = () => S.token ? sairTela(sair) : null;
  $('#bQuem').onclick = () => S.token ? sairTela(telaMais) : null;
  window.addEventListener('online', () => { status(); sincronizar(); });
  window.addEventListener('offline', status);
  window.addEventListener('beforeunload', e => { if (SUJO) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sincronizar(); });
  setInterval(() => sincronizar(), 120000); setInterval(relogioMsg, 8000); window.addEventListener('online', () => trocaMsg()); setInterval(() => enviaRasc().catch(() => { }), 60000);
  if (!S.api) return telaServidor();
  // aparelho parado há mais de 30 dias, sem nada a enviar: apaga a cópia mesmo sem internet
  if (S.user && S.sync.ultima && Date.now() - Date.parse(S.sync.ultima) > 30 * 864e5 && !S.fila.length && !temUrna() && !temRasc()) { await apagaAparelho(); telaLogin(); return toast('Este aparelho ficou mais de 30 dias sem se conectar. Os dados foram apagados; entre de novo.', 7000); }
  if (!S.token || !S.user) return telaLogin();
  carregaAssinatura();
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
