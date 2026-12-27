/* Questionário psicossocial: página que o funcionário abre pelo link, sem senha e sem se identificar.
   As respostas ficam só na memória da página até o envio; o aparelho guarda apenas que já houve um envio por este link. */
(function () {
'use strict';
const P = window.PSI, T = location.hash.slice(1), $ = s => document.querySelector(s), $$ = s => Array.from(document.querySelectorAll(s)), N = P.Q.length;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const codigo = () => { const a = new Uint8Array(24); crypto.getRandomValues(a); return Array.from(a, x => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join(''); };
/* modo coletivo: ligado pelo técnico dentro do portal, neste aparelho, por até 12 horas. Depois de cada envio volta ao começo, em branco */
const COL = 'romseg_psicol_' + T.slice(0, 12); let coletivo = (() => { try { return Date.now() - Number(localStorage.getItem(COL) || 0) < 12 * 36e5; } catch (e) { return false; } })();
const MARCA = 'romseg_psi_' + T.slice(0, 12), jaFoi = () => { try { return localStorage.getItem(MARCA) === '1'; } catch (e) { return false; } };
let D = null, R = null, FEITO = false;
const zera = () => { R = { id: codigo(), funcao: '', outra: false, tempo: '', resp: Array(N).fill(null), coment: '' }; };
function toast(m, ms) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), ms || 4000); }
async function api(txt, fn, ...args) {
  $('#busyT').textContent = txt; $('#busy').classList.add('on');
  try {
    let r; try { r = await fetch(window.ROMSEG_API, { method: 'POST', body: JSON.stringify({ fn, args: [T, ...args] }), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' }); } catch (e) { throw Error('Sem conexão. Confira a internet e tente de novo.'); }
    let j; try { j = await r.json(); } catch (e) { throw Error('O servidor não respondeu. Tente de novo em alguns minutos.'); }
    if (!j.ok) throw Error(j.error || 'Erro no servidor.'); return j.data;
  } finally { $('#busy').classList.remove('on'); }
}
const mostra = html => { $('#view').innerHTML = html; window.scrollTo(0, 0); const h = $('#view h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } };
const aviso = (tit, txt) => mostra(`<h1>${tit}</h1><p>${txt}</p>`);
const repetido = () => aviso('Este celular já respondeu', 'Cada celular envia uma vez só. Obrigado por participar!');
let relogio = 0;
function proxima() { clearTimeout(relogio); zera(); inicio(); }
function barra() {
  const b = $('#col'); b.hidden = !coletivo; if (!coletivo) return;
  $('#colX').onclick = () => { if (!confirm('Desligar o modo coletivo neste aparelho?')) return; try { localStorage.removeItem(COL); localStorage.setItem(MARCA, '1'); } catch (e) { } coletivo = false; R = null; barra(); aviso('Modo coletivo desligado', 'Este aparelho não envia mais respostas por este link.'); };
  // resposta deixada pela metade: depois de 5 minutos parado, volta ao começo para a próxima pessoa não ver
  let t = 0; ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { clearTimeout(t); t = setTimeout(() => { if (coletivo && R) proxima(); }, 5 * 6e4); }));
}
function inicio() {
  const lista = D.funcoes.length > 0, op = D.funcoes.map(f => `<option ${!R.outra && R.funcao === f ? 'selected' : ''}>${esc(f)}</option>`).join('');
  mostra(`<h1>Como está o seu trabalho?</h1><p>${esc(D.empresa)}<br>São ${N} perguntas rápidas. Leva poucos minutos.</p>
   <div class="psa"><b>Não pedimos o seu nome.</b><br>Nem CPF, nem matrícula. A empresa recebe só o resultado somado das respostas.${D.poucos ? '<br><br><b>Como são poucos funcionários, pode dar para perceber quem respondeu.</b> Se não se sentir à vontade em alguma pergunta, use "Prefiro não responder".' : ''}</div>
   <div class="f"><label for="fu">Qual a sua função?</label>${lista ? `<select id="fu"><option value="">Escolha</option>${op}<option value="*" ${R.outra ? 'selected' : ''}>Outra função</option></select>` : ''}<input id="fo" maxlength="80" placeholder="Escreva a sua função" aria-label="Escreva a sua função" value="${esc(R.outra || !lista ? R.funcao : '')}" ${lista && !R.outra ? 'hidden' : ''}></div>
   <div class="f"><label>Há quanto tempo você trabalha nesta empresa?</label><div class="pso" role="group">${P.TEMPO.map((t, i) => `<button data-t="${i + 1}" aria-pressed="${R.tempo === String(i + 1)}">${t}</button>`).join('')}</div></div>
   <button class="psb" id="ir">Começar</button>`);
  if (lista) $('#fu').onchange = e => { R.outra = e.target.value === '*'; $('#fo').hidden = !R.outra; if (R.outra) $('#fo').focus(); };
  $$('[data-t]').forEach(b => b.onclick = () => { R.tempo = b.dataset.t; $$('[data-t]').forEach(x => x.setAttribute('aria-pressed', x === b)); });
  $('#ir').onclick = () => {
    R.funcao = (lista && !R.outra ? $('#fu').value : $('#fo').value).trim(); if (!R.funcao) return toast('Informe a sua função.'); if (!R.tempo) return toast('Informe há quanto tempo trabalha na empresa.');
    const i = R.resp.indexOf(null); pergunta(i < 0 ? 0 : i);
  };
}
function pergunta(i) {
  if (i < 0) return inicio(); if (i >= N) return fim();
  mostra(`<div class="psp" role="progressbar" aria-valuemin="0" aria-valuemax="${N}" aria-valuenow="${i}"><i style="width:${i / N * 100}%"></i></div><small>Pergunta ${i + 1} de ${N}</small><h1 class="psq1">${esc(P.Q[i])}</h1>
   <div class="pso gr" role="group">${P.OP.map((t, k) => `<button data-r="${k + 1}" aria-pressed="${R.resp[i] === k + 1}">${t}</button>`).join('')}</div>
   <button class="psn" data-r="0" aria-pressed="${R.resp[i] === 0}">Prefiro não responder</button><div class="psv"><button id="vo">‹ Voltar</button>${R.resp[i] !== null ? '<button id="av">Avançar ›</button>' : ''}</div>`);
  let indo = false;
  $$('[data-r]').forEach(b => b.onclick = () => { if (indo) return; indo = true; R.resp[i] = +b.dataset.r; $$('[data-r]').forEach(x => x.setAttribute('aria-pressed', x === b)); setTimeout(() => pergunta(i + 1), 220); });
  $('#vo').onclick = () => { if (!indo) pergunta(i - 1); }; if ($('#av')) $('#av').onclick = () => { if (!indo) pergunta(i + 1); };
}
function fim() {
  mostra(`<div class="psp"><i style="width:100%"></i></div><small>Última etapa</small><h1>Quer comentar alguma coisa?</h1><p>É opcional. Não escreva o seu nome nem o de colegas.</p><textarea id="co" rows="6" maxlength="1000" aria-label="Comentário">${esc(R.coment)}</textarea><button class="psb" id="en">Enviar respostas</button><div class="psv"><button id="vo">‹ Voltar</button></div>`);
  $('#co').oninput = e => { R.coment = e.target.value; }; $('#vo').onclick = () => pergunta(N - 1);
  $('#en').onclick = async () => {
    if (!R.resp.some(x => x > 0)) return toast('Responda a pelo menos uma pergunta.');
    try { await api('Enviando…', 'psicoEnviar', { id: R.id, funcao: R.funcao, tempo: R.tempo, resp: R.resp.map(x => x || 0), coment: R.coment }); } catch (e) { return toast(e.message, 7000); }
    if (coletivo) { R = null; aviso('Respostas enviadas', 'Obrigado por participar! Entregue o aparelho para a próxima pessoa.'); $('#view').insertAdjacentHTML('beforeend', '<button class="psb" id="px">Próxima pessoa</button>'); $('#px').onclick = proxima; relogio = setTimeout(proxima, 8000); return; }
    FEITO = true; R = null; try { localStorage.setItem(MARCA, '1'); } catch (e) { }
    aviso('Respostas enviadas', 'Obrigado por participar! Você já pode fechar esta página.');
  };
}
window.addEventListener('beforeunload', e => { if (R && !FEITO && R.resp.some(x => x !== null)) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('hashchange', () => location.reload());
(async () => { if (!T) return aviso('Link incompleto', 'Abra o link completo que você recebeu.'); try { D = await api('Abrindo…', 'psicoAbrir'); zera(); barra(); jaFoi() && !coletivo ? repetido() : inicio(); } catch (e) { aviso('Não foi possível abrir', esc(e.message)); } })();
})();
