/* Página que o cliente abre pelo link, sem senha. O código fica depois do # e só vale para uma tarefa.
   Nada é guardado no aparelho do cliente: o rascunho fica no servidor. */
(function () {
'use strict';
const T = location.hash.slice(1), $ = s => document.querySelector(s), $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let MIN = 200;   // mínimo de caracteres da descrição: vale o que o servidor informar (MIN_DESC no Codigo.gs); 200 é o do servidor antigo
const CAMPOS = [['razao', 'Nome empresarial', 'c12', 1], ['cnpj', 'CNPJ', 'c6', 1], ['cep', 'CEP', 'c6', 1], ['endereco', 'Endereço', 'c12', 1], ['cidade', 'Cidade', 'c8', 1], ['uf', 'Estado', 'c4', 1], ['telefone', 'Telefone', 'c6', 1], ['email', 'E-mail', 'c6', 1], ['responsavel', 'Responsável pela empresa', 'c12', 1], ['cpf', 'CPF do responsável', 'c6', 1], ['cargo', 'Cargo', 'c6', 1]];
let D = null, SUJO = false;
function toast(m, ms) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), ms || 4000); }
async function api(txt, fn, ...args) {
  $('#busyT').textContent = txt; $('#busy').classList.add('on');
  try {
    let r; try { r = await fetch(window.ROMSEG_API, { method: 'POST', body: JSON.stringify({ fn, args: [T, ...args] }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' }); } catch (e) { throw Error('Sem conexão. Confira a internet e tente de novo.'); }
    let j; try { j = await r.json(); } catch (e) { throw Error('O servidor não respondeu. Tente de novo em alguns minutos.'); }
    if (!j.ok) throw Error(j.error || 'Erro no servidor.'); return j.data;
  } finally { $('#busy').classList.remove('on'); }
}
const cpfOk = t => { const n = t.replace(/\D/g, ''); if (n.length !== 11 || /^(\d)\1+$/.test(n)) return false; const dv = q => { let s = 0; for (let i = 0; i < q; i++) s += n[i] * (q + 1 - i); return (s * 10 % 11) % 10; }; return dv(9) === +n[9] && dv(10) === +n[10]; };
function aviso(tit, txt) { $('#view').innerHTML = `<h1>${tit}</h1><p>${txt}</p>`; }
function blocoPsico() {
  const p = D.psico; if (p.q) p.link = new URL('psico.html', location.href.split('#')[0].split('?')[0]).href + '#' + p.q; if (!p.link && !p.feito) return '';
  return `<div class="sec"><h2>Questionário de avaliação psicossocial</h2><div style="padding:6px 20px 20px">${p.feito ? '<p><span class="tag s-ok">Informado</span> Obrigado! A Romseg vai conferir as respostas.</p>' : `<p>Envie o link do questionário aos empregados. Eles respondem pelo celular, sem se identificar. Quando todos tiverem respondido, confirme abaixo.</p>${p.q ? `<p class="hint">${p.n === 1 ? '1 pessoa já respondeu' : (p.n || 0) + ' pessoas já responderam'}${p.total ? ' de ' + p.total : ''}${p.prazo ? ' · prazo até ' + p.prazo.split('-').reverse().join('/') : ''}</p>` : ''}<div class="cbtns"><a class="btn" href="${esc(p.link)}" target="_blank" rel="noopener noreferrer">Abrir questionário</a><button id="pC">Copiar link</button><button class="pri" id="pO">Todos já responderam</button></div>`}</div></div>`;
}
function ligaPsico() {
  if ($('#pC')) $('#pC').onclick = async () => { try { await navigator.clipboard.writeText(D.psico.link); toast('Link copiado'); } catch (e) { toast('Não foi possível copiar.'); } };
  if ($('#pO')) $('#pO').onclick = async () => { if (!confirm('Confirma que todos os empregados já responderam ao questionário?')) return; try { await api('Registrando…', 'formPsico'); D.psico.feito = true; $('#psi').innerHTML = blocoPsico(); toast('Confirmação registrada'); } catch (e) { toast(e.message, 6000); } };
}
function tela() {
  if (D.enviado) { $('#view').innerHTML = `<h1>Formulário enviado</h1><p>Obrigado! A Romseg recebeu os dados da <b>${esc(D.empresa)}</b>. Se precisar corrigir algo, peça à Romseg para reabrir o formulário.</p><div id="psi">${blocoPsico()}</div>`; return ligaPsico(); }
  $('#view').innerHTML = `<h1>${esc(D.empresa)}</h1><p>Precisamos destas informações para elaborar o Programa de Gerenciamento de Riscos (PGR). Você pode salvar e continuar depois, pelo mesmo link.</p><div id="psi">${blocoPsico()}</div>
   <div class="sec"><h2>1. Identificação da empresa</h2><div class="in">${CAMPOS.map(([k, l, c]) => `<div class="f ${c}"><label for="i_${k}">${l} *</label><input id="i_${k}" data-k="${k}" maxlength="300" value="${esc(D.campos[k])}"></div>`).join('')}
    <div class="f c12"><label>Logomarca atual da empresa</label><div class="cbtns"><label class="btn">Escolher imagem<input type="file" id="lg" accept="image/png,image/jpeg" hidden></label><span class="hint" id="lgT" style="align-self:center">${D.temLogo ? 'Logomarca recebida' : 'PNG ou JPG'}</span></div></div></div></div>
   <div class="grp">2. Setores, funções e atividades</div><p class="hint">Inclua todas as funções. Descreva as atividades com detalhes, com pelo menos ${MIN} caracteres: o que a pessoa faz, com quais máquinas, produtos e materiais, e onde.</p>
   <div id="fs"></div><button id="fA">+ Adicionar função</button>
   <p class="hint" style="margin-top:28px">Os dados informados aqui serão usados pela Romseg somente para elaborar o PGR da empresa.</p>
   <div class="formbar"><button id="sv">Salvar e continuar depois</button><button class="pri" id="en">Enviar à Romseg</button></div>`;
  ligaPsico(); funcoes();
  $$('[data-k]').forEach(el => el.oninput = () => { D.campos[el.dataset.k] = el.value; tiraErro(el); SUJO = true; });
  $('#fA').onclick = () => { const u = D.funcoes[D.funcoes.length - 1]; D.funcoes.push({ setor: u ? u.setor : '', funcao: '', qtd: '', desc: '' }); SUJO = true; funcoes(); $$('#fs .qcard').pop().scrollIntoView({ behavior: 'smooth' }); };
  $('#lg').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { await api('Enviando logomarca…', 'formLogo', await reduz(f)); $('#lgT').textContent = 'Logomarca recebida'; toast('Logomarca enviada'); } catch (x) { toast(x.message, 6000); } };
  $('#sv').onclick = async () => { try { await api('Salvando…', 'formSalvar', { campos: D.campos, funcoes: D.funcoes }, false); SUJO = false; toast('Salvo. Para continuar, abra o mesmo link.'); } catch (e) { toast(e.message, 7000); } };
  $('#en').onclick = envia;
}
function funcoes() {
  if (!D.funcoes.length) D.funcoes.push({ setor: '', funcao: '', qtd: '', desc: '' });
  $('#fs').innerHTML = D.funcoes.map((x, i) => `<div class="qcard"><div class="ocab"><b>Função ${i + 1}</b>${D.funcoes.length > 1 ? `<button class="sm dan" data-rm="${i}">Remover</button>` : ''}</div><div class="ocor"><div class="in"><div class="f c6"><label for="s${i}">Setor *</label><input id="s${i}" data-f="${i}.setor" maxlength="120" value="${esc(x.setor)}"></div><div class="f c6"><label for="n${i}">Função *</label><input id="n${i}" data-f="${i}.funcao" maxlength="120" value="${esc(x.funcao)}"></div>
    <div class="f c12"><label for="q${i}">Quantidade de empregados *</label><input id="q${i}" data-f="${i}.qtd" inputmode="numeric" maxlength="5" style="max-width:140px" value="${esc(x.qtd)}"></div><div class="f c12"><label for="d${i}">Descrição das atividades *</label><textarea id="d${i}" data-f="${i}.desc" rows="6" maxlength="4000">${esc(x.desc)}</textarea><div class="cont" id="c${i}"></div></div></div></div></div>`).join('');
  const conta = i => { const n = D.funcoes[i].desc.trim().length; $('#c' + i).textContent = n >= MIN ? 'Descrição suficiente' : `Escreva mais ${MIN - n} ${MIN - n === 1 ? 'caractere' : 'caracteres'}`; };
  D.funcoes.forEach((_, i) => conta(i));
  $$('[data-f]').forEach(el => el.oninput = () => { const [i, k] = el.dataset.f.split('.'); D.funcoes[+i][k] = el.value; tiraErro(el); SUJO = true; if (k === 'desc') conta(+i); });
  $$('[data-rm]').forEach(b => b.onclick = () => { if (confirm('Remover esta função?')) { D.funcoes.splice(+b.dataset.rm, 1); SUJO = true; funcoes(); } });
}
/* campo com erro: contorno e fundo vermelhos, com o motivo escrito embaixo */
function tiraErro(el) { el.classList.remove('falta'); el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); const m = $('#er_' + el.id); if (m) m.remove(); }
function poeErro(el, t) { tiraErro(el); el.classList.add('falta'); el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', 'er_' + el.id); el.insertAdjacentHTML('afterend', `<div class="erf" id="er_${el.id}">${esc(t)}</div>`); }
async function envia() {
  const ruins = [], marca = (el, t) => { poeErro(el, el.value.trim() && t || 'Preencha este campo.'); ruins.push(el); };
  $$('[data-k],[data-f]').forEach(tiraErro);
  const MOT = { cnpj: [v => [11, 14].includes(v.replace(/\W/g, '').length), 'CNPJ incompleto. Confira os números.'], cpf: [cpfOk, 'CPF inválido. Confira os números.'], email: [v => /^\S+@\S+\.\S+$/.test(v), 'E-mail inválido. Ex.: nome@empresa.com.br'] };
  CAMPOS.forEach(([k]) => { const el = $('#i_' + k), v = el.value.trim(), m = MOT[k]; if (!v || (m && !m[0](v))) marca(el, m && m[1]); });
  D.funcoes.forEach((x, i) => { if (!x.setor.trim()) marca($('#s' + i)); if (!x.funcao.trim()) marca($('#n' + i)); if (!/^[1-9]\d*$/.test(x.qtd.trim())) marca($('#q' + i), 'Informe um número maior que zero.'); if (x.desc.trim().length < MIN) marca($('#d' + i), `Descreva com pelo menos ${MIN} caracteres.`); });
  if (ruins.length) { ruins[0].focus(); ruins[0].scrollIntoView({ block: 'center' }); return toast(`Confira ${ruins.length === 1 ? 'o campo marcado' : 'os ' + ruins.length + ' campos marcados'} em vermelho.`, 6000); }
  if (!confirm('Enviar o formulário à Romseg? Depois de enviado, só a Romseg pode reabrir para correção.')) return;
  try { await api('Enviando…', 'formSalvar', { campos: D.campos, funcoes: D.funcoes }, true); SUJO = false; D.enviado = true; tela(); window.scrollTo(0, 0); } catch (e) { toast(e.message, 7000); }
}
async function reduz(f) {
  const u = URL.createObjectURL(f);
  try { const im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = () => no(Error('Imagem não suportada. Use PNG ou JPG.')); im.src = u; });
    const k = Math.min(1, 1200 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    const p = c.toDataURL('image/png').split(',')[1]; if (p.length < 1900000) return p; const g = c.getContext('2d'); g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); return c.toDataURL('image/jpeg', .85).split(',')[1];
  } finally { URL.revokeObjectURL(u); }
}
window.addEventListener('beforeunload', e => { if (SUJO) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('hashchange', () => location.reload());
(async () => { if (!T) return aviso('Link incompleto', 'Abra o link completo enviado pela Romseg.'); try { D = await api('Abrindo…', 'formAbrir'); MIN = +D.min || MIN; tela(); } catch (e) { aviso('Não foi possível abrir', esc(e.message)); } })();
})();
