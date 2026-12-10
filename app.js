{
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const CFG = window.LISTA_CONFIG || {};
const SF = 'https://api.scryfall.com';
const TOKEN_KEY = 'lista-cartas-token';
const st = { cards: [], users: {}, me: null, token: null, tab: 'procurando', mine: false, q: '', group: 'pessoa', view: 'cartas', closed: new Set(), selMode: false, sel: new Set(), mode: 'loading', flip: {}, modal: null, after: null };
const PREFS_KEY = 'lista-cartas-prefs';
try { const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); if (p.view === 'lista') st.view = 'lista'; if (Array.isArray(p.closed)) st.closed = new Set(p.closed.map(String)); } catch {}
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ view: st.view, closed: [...st.closed] })); } catch {} };

/* ---------- banco (Supabase) ---------- */
let sb = null;
try { if (CFG.url && CFG.key && window.supabase) sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: false, autoRefreshToken: false } }); } catch {}

const ERR = {
  sessao_invalida: 'Sua sessão expirou. Entre de novo.', usuario_existe: 'Esse usuário já existe. Escolha outro ou entre.',
  usuario_formato: 'Usuário: 3 a 20 caracteres, só letras minúsculas, números, ponto ou _.', senha_curta: 'A senha precisa ter de 6 a 72 caracteres.',
  login_invalido: 'Usuário ou senha incorretos.', bloqueado: 'Muitas tentativas erradas. Espere 10 minutos e tente de novo.',
  sem_permissao: 'Só quem cadastrou a carta pode fazer isso.', so_organizador: 'Só o organizador pode fazer isso.',
  limite_cartas: 'Você chegou ao limite de 300 cartas.', ja_resolvida: 'Essa carta já foi resolvida.',
  senha_atual_errada: 'A senha atual não confere.', usuario_nao_existe: 'Não existe ninguém com esse usuário.',
  apelido_invalido: 'O apelido precisa ter de 1 a 40 caracteres.', lista_grande: 'Lista grande demais: importe até 200 linhas por vez.', acao_invalida: 'Ação não reconhecida.', carta_nao_existe: 'Essa carta não está mais na lista.'
};
const errMsg = (e, fb) => { const m = String(e?.message || e || ''); if (/schema cache|PGRST20[25]/.test(m + (e?.code || ''))) return 'O banco ainda não foi preparado: rode o supabase.sql no SQL Editor do Supabase.'; const k = Object.keys(ERR).find(k => m.includes(k)); return k ? ERR[k] : fb || 'Algo deu errado. Confira a internet e tente de novo.'; };
async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) { if (String(error.message).includes('sessao_invalida')) logoutLocal(); throw error; }
  if (data && data.error) throw new Error(data.error);
  return data;
}
const call = (fn, args, ok) => rpc(fn, { p_token: st.token, ...args }).then(r => { if (ok) toast(ok); load(); return r; }).catch(e => { toast(errMsg(e)); load(); throw e; });

async function init() {
  renderBar();
  if (!sb) { st.mode = 'noconfig'; return renderAll(); }
  try { st.token = localStorage.getItem(TOKEN_KEY); } catch {}
  if (st.token) { try { st.me = await rpc('mtg_me', { p_token: st.token }); } catch {} if (!st.me) logoutLocal(true); }
  renderAll();
  await load();
  sb.channel('cartas').on('postgres_changes', { event: '*', schema: 'public', table: 'mtg_cards' }, () => { clearTimeout(st.lt); st.lt = setTimeout(load, 250); }).subscribe();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(() => { if (!document.hidden) load(); }, 60000);
}
async function load() {
  const [c, u] = await Promise.all([
    sb.from('mtg_cards').select('*').order('created_at', { ascending: false }),
    sb.from('mtg_users').select('id,username,nick,is_admin')]);
  if (c.error || u.error) { if (st.mode !== 'ok') { st.mode = 'error'; renderAll(); } return; }
  st.cards = c.data; st.users = Object.fromEntries(u.data.map(x => [x.id, x])); st.mode = 'ok';
  if (st.me && st.users[st.me.id]) st.me = { ...st.me, ...st.users[st.me.id] };
  renderTop(); renderMain();
}
function setSession(r) { st.token = r.token; st.me = r.user; try { localStorage.setItem(TOKEN_KEY, r.token); } catch {} }
function logoutLocal(quiet) { st.token = null; st.me = null; st.mine = false; st.selMode = false; st.sel.clear(); renderSelBar(); try { localStorage.removeItem(TOKEN_KEY); } catch {} if (!quiet) renderAll(); }

/* ---------- utilidades ---------- */
let tt;
function toast(m) { const e = $('#toast'); e.textContent = m; e.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => e.classList.remove('on'), 3000); }
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copiado'); } catch { toast('Não deu para copiar. Selecione o texto e copie.'); } }
const safeImg = u => typeof u === 'string' && u.startsWith('https://cards.scryfall.io/') ? u : '';
const safeUri = u => typeof u === 'string' && u.startsWith('https://scryfall.com/') ? u : '';
const size = (u, s) => u.replace(/\/(small|normal|large)\//, `/${s}/`);
const nick = id => st.users[id]?.nick || 'Alguém';
const title = c => c.printed_name && c.printed_name !== c.name ? `${c.printed_name} (${c.name})` : c.name;
const where = c => c.any_print ? 'qualquer edição' : `${String(c.set_code).toUpperCase()} #${c.number}`;
const finTxt = f => f === 'foil' ? 'foil' : f === 'etched' ? 'etched' : '';
const need = fn => st.me ? fn() : authModal('in', fn);
function modal(html, cls = '') {
  close();
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="panel ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  m.addEventListener('mousedown', e => { if (e.target === m) close(); });
  document.body.append(m); st.modal = m;
  setTimeout(() => m.querySelector('[autofocus]')?.focus(), 30);
  return m;
}
function close() { st.modal?.remove(); st.modal = null; }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && st.modal) close(); });
function confirmBox(msg, label, fn) {
  modal(`<h2>Tem certeza?</h2><p>${esc(msg)}</p><div class="foot"><button class="btn" data-a="close">Cancelar</button><button class="btn pri" data-a="yes" autofocus>${esc(label)}</button></div>`);
  st.modal.querySelector('[data-a=yes]').onclick = () => { close(); fn(); };
}

/* ---------- telas ---------- */
function renderAll() { renderTop(); renderBar(); renderMain(); }
const mine = c => !!st.me && c.user_id === st.me.id;
const selectable = c => st.selMode && mine(c);
const checkMark = c => selectable(c) ? `<span class="check ${st.sel.has(c.id) ? 'on' : ''}" aria-hidden="true"></span>` : '';
// barra fixa da edição em massa
function renderSelBar() {
  let el = document.getElementById('selbar');
  if (!st.selMode || !st.me) { el?.remove(); document.body.classList.remove('selecting'); return; }
  if (!el) { el = document.createElement('div'); el.id = 'selbar'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Edição em massa'); document.body.append(el); }
  document.body.classList.add('selecting');
  const own = new Set(st.cards.filter(mine).map(c => c.id));
  for (const id of [...st.sel]) if (!own.has(id)) st.sel.delete(id);
  const n = st.sel.size, vis = visible().filter(mine), allOn = vis.length && vis.every(c => st.sel.has(c.id)), dis = n ? '' : 'disabled';
  el.innerHTML = `<div class="in"><div class="selinfo"><b>${n}</b> ${n === 1 ? 'carta selecionada' : 'cartas selecionadas'}
      <button class="lnk" data-a="${allOn ? 'selNone' : 'selAll'}">${allOn ? 'Limpar seleção' : `Selecionar as minhas visíveis (${vis.length})`}</button></div>
    <div class="selacts">
      <button class="btn sm pri" data-a="bulk" data-op="ok" ${dis}>Consegui</button>
      <button class="btn sm" data-a="bulk" data-op="procurando" ${dis}>Voltar a procurar</button>
      <button class="btn sm" data-a="bulk" data-op="any" ${dis}>Qualquer edição</button>
      <button class="btn sm" data-a="bulk" data-op="exact" ${dis}>Edição exata</button>
      <button class="btn sm" data-a="bulk" data-op="nonfoil" ${dis}>Normal</button>
      <button class="btn sm" data-a="bulk" data-op="foil" ${dis}>Foil</button>
      <button class="btn sm" data-a="bulk" data-op="note" ${dis}>Observação…</button>
      <button class="btn sm danger" data-a="bulk" data-op="delete" ${dis}>Excluir</button>
    </div></div>`;
}
async function bulk(op) {
  const ids = [...st.sel]; if (!ids.length) return;
  const run = (action, p, msg) => rpc('mtg_bulk', { p_token: st.token, p_ids: ids, p_action: action, p: p || {} })
    .then(n => { toast(msg(n)); if (action === 'delete') st.sel.clear(); load(); })
    .catch(e => { toast(errMsg(e)); load(); });
  const many = n => `${n} ${n === 1 ? 'carta' : 'cartas'}`;
  if (op === 'ok') return run('ok', {}, n => `${many(n)} marcadas como resolvidas`);
  if (op === 'procurando') return run('procurando', {}, n => `${many(n)} voltaram para "procurando"`);
  if (op === 'any') return run('edit', { any_print: true }, n => `${many(n)} agora aceitam qualquer edição`);
  if (op === 'exact') return run('edit', { any_print: false }, n => `${many(n)} agora pedem a edição exata`);
  if (op === 'nonfoil' || op === 'foil') return run('edit', { finish: op }, n => `${many(n)} agora ${op === 'foil' ? 'foil' : 'normais'}`);
  if (op === 'delete') return confirmBox(`Excluir ${many(ids.length)} da sua lista? Não dá para desfazer.`, 'Excluir', () => run('delete', {}, n => `${many(n)} excluídas`));
  if (op === 'note') {
    const m = modal(`<form><h2>Observação</h2><p class="mute">Vale para as ${many(ids.length)} selecionadas. Deixe em branco para apagar a observação delas.</p>
      <input id="bn" maxlength="200" placeholder="Idioma, estado, preço máximo…" autofocus>
      <div class="foot"><button type="button" class="btn" data-a="close">Cancelar</button><button class="btn pri">Aplicar</button></div></form>`);
    m.querySelector('form').onsubmit = e => { e.preventDefault(); const v = m.querySelector('#bn').value; close(); run('edit', { note: v }, n => `Observação aplicada em ${many(n)}`); };
  }
}
function renderTop() {
  const n = s => st.cards.filter(c => c.status === s).length;
  const who = st.me
    ? `<span class="me">Olá, <b>${esc(st.me.nick)}</b>${st.me.is_admin ? ' · organizador' : ''}</span><button class="btn sm ghost" data-a="account">Conta</button><button class="btn sm ghost" data-a="logout">Sair</button>`
    : `<button class="btn ghost" data-a="login">Entrar ou cadastrar</button>`;
  $('#top').innerHTML = `<div class="in"><div class="head"><div><span class="label">${esc(CFG.etiqueta || 'Lista colaborativa')}</span><h1>${esc(CFG.evento || 'Caça às cartas')}</h1><p class="sub">${esc(CFG.subtitulo || '')}</p></div>
    <div class="who">${who}<button class="btn pri" data-a="add">+ Adicionar carta</button></div></div>
    </div><div class="band-score"><div class="score">${[['procurando', 'procurando'], ['achada', 'achadas'], ['ok', 'resolvidas']].map(([k, l]) => `<button class="${k}" data-tab="${k}"><span>${l}</span><b>${st.mode === 'ok' ? n(k) : '–'}</b></button>`).join('')}</div></div>`;
}
function renderBar() {
  const tabs = [['procurando', 'Procurando'], ['achada', 'Achadas'], ['ok', 'Resolvidas'], ['todas', 'Todas']];
  $('#bar').innerHTML = `<div class="in"><div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${st.tab === k}" class="${st.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>
    <input class="q" id="q" type="search" placeholder="Buscar carta, coleção ou pessoa" aria-label="Buscar" value="${esc(st.q)}">
    <div class="tabs view" role="group" aria-label="Visualização">${[['cartas', 'Cartas'], ['lista', 'Lista']].map(([k, l]) => `<button type="button" data-view="${k}" aria-pressed="${st.view === k}" class="${st.view === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <select id="group" aria-label="Organizar a lista">${[['pessoa', 'Por pessoa'], ['nome', 'Por nome da carta'], ['recentes', 'Mais recentes']].map(([k, l]) => `<option value="${k}" ${st.group === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${st.me ? `<label class="chk"><input type="checkbox" id="mine" ${st.mine ? 'checked' : ''}> Só as minhas</label>` : ''}
    <span class="spacer"></span>${st.me ? `<button class="btn sm ${st.selMode ? 'pri' : ''}" data-a="selMode" aria-pressed="${st.selMode}">${st.selMode ? 'Concluir edição' : 'Editar várias'}</button>` : ''}<button class="btn sm" data-a="share">Texto para o WhatsApp</button></div>`;
}
function visible() {
  const q = norm(st.q);
  return st.cards.filter(c => (st.tab === 'todas' || c.status === st.tab)
    && (!st.mine || (st.me && c.user_id === st.me.id))
    && (!q || norm([c.name, c.printed_name, c.set_name, c.set_code, c.number, c.any_print ? 'qualquer edicao' : '', nick(c.user_id), st.users[c.user_id]?.username, c.note].join(' ')).includes(q)));
}
const byName = (a, b) => a.name.localeCompare(b.name);
function renderMain() {
  const main = h => { $('#main').innerHTML = `<div class="wrap">${h}</div>`; renderSelBar(); };
  if (st.mode === 'noconfig') return main(`<div class="empty"><h2>Falta configurar</h2><p>Preencha o config.js com o endereço e a chave do Supabase.</p></div>`);
  if (st.mode === 'loading') return main(`<p class="empty">Carregando a lista…</p>`);
  if (st.mode === 'error') return main(`<div class="empty"><h2>Não deu para carregar a lista</h2><p>Confira a internet. Se for a primeira vez, rode o supabase.sql no projeto.</p><button class="btn" data-a="reload">Tentar de novo</button></div>`);
  if (!st.cards.length) return main(`<div class="empty"><h2>O fichário está vazio</h2><p>Cadastre a primeira carta que você procura. Você escolhe a coleção e a arte exatas.</p><button class="btn pri" data-a="add">+ Adicionar carta</button></div>`);
  const list = visible();
  if (!list.length) return main(`<div class="empty"><h2>Nada por aqui</h2><p>Nenhuma carta neste filtro${st.q ? ' com essa busca' : ''}.</p></div>`);
  if (st.group === 'pessoa') {
    const g = {};
    for (const c of list) (g[c.user_id] ||= []).push(c);
    const ids = Object.keys(g).sort((a, b) => (st.me && a === st.me.id ? -1 : st.me && b === st.me.id ? 1 : nick(a).localeCompare(nick(b))));
    const allClosed = ids.every(id => st.closed.has(id));
    const tools = ids.length > 1 ? `<div class="gtools"><button class="btn sm ghost" data-a="${allClosed ? 'openAll' : 'closeAll'}">${allClosed ? 'Abrir todas as listas' : 'Fechar todas as listas'}</button></div>` : '';
    return main(tools + ids.map(id => {
      const open = !st.closed.has(id), n = g[id].reduce((t, c) => t + c.qty, 0);
      return `<section class="group ${open ? '' : 'closed'}"><h2><button type="button" class="gtog" data-a="gtoggle" data-g="${esc(id)}" aria-expanded="${open}"><span class="chev" aria-hidden="true"></span>${st.me && id === st.me.id ? 'Minhas cartas' : esc(nick(id))} <small>${g[id].length} ${g[id].length === 1 ? 'linha' : 'linhas'} · ${n} ${n === 1 ? 'carta' : 'cartas'}${st.users[id] ? ' · @' + esc(st.users[id].username) : ''}</small></button></h2>
      ${open ? block(g[id].sort(byName)) : ''}</section>`;
    }).join(''));
  }
  const sorted = st.group === 'nome' ? [...list].sort(byName) : list;
  main(block(sorted));
}
function actions(c) {
  const mineC = !!st.me && c.user_id === st.me.id, adm = !!st.me?.is_admin, finder = !!st.me && c.found_by === st.me.id;
  let acts = '';
  if (c.status === 'procurando') {
    if (!mineC) acts += `<button class="btn sm gold" data-a="found">Achei!</button>`;
    else acts += `<button class="btn sm" data-a="ok">Consegui</button>`;
  } else if (c.status === 'achada') {
    if (mineC || adm) acts += `<button class="btn sm pri" data-a="ok">Consegui</button>`;
    if (mineC || adm || finder) acts += `<button class="btn sm" data-a="undo">${finder && !mineC ? 'Desfazer' : 'Não era essa'}</button>`;
  } else if (mineC || adm) acts += `<button class="btn sm" data-a="undo">Reabrir</button>`;
  if (mineC || adm) acts += `<button class="btn sm ghost" data-a="edit">Editar</button>`;
  return acts;
}
const statusTag = c => c.status === 'ok' ? '<span class="st ok">Resolvida</span>' : c.status === 'achada' ? '<span class="st achada">Achada</span>' : '<span class="st procurando">Procurando</span>';
// linha da visualização em lista
function lrow(c) {
  const src = safeImg(c.img), fin = finTxt(c.finish), acts = st.selMode ? '' : actions(c), pickable = selectable(c);
  return `<div class="lrow ${c.status}${pickable ? ' pickable' : ''}${st.sel.has(c.id) ? ' picked' : ''}" data-id="${esc(c.id)}"${pickable ? ' data-a="pick"' : ''}>
    <button class="lthumb" data-a="${pickable ? 'pick' : 'zoom'}" aria-label="${pickable ? (st.sel.has(c.id) ? 'Desmarcar ' : 'Selecionar ') + esc(title(c)) : 'Ver ' + esc(title(c)) + ' maior'}"${pickable ? ` aria-pressed="${st.sel.has(c.id)}"` : ''}>${checkMark(c)}${src ? `<img src="${esc(size(src, 'small'))}" alt="" loading="lazy">` : ''}</button>
    <span class="lqty">${c.qty}×</span>
    <div class="linfo"><div class="lname">${esc(title(c))}${fin ? `<span class="pill f">${fin}</span>` : ''}</div>
      <div class="lsub">${c.any_print ? '<b class="any">Qualquer edição</b>' : `${esc(where(c))} · ${esc(c.set_name || '')}`}${st.group !== 'pessoa' ? ` · para <b>${esc(nick(c.user_id))}</b>` : ''}${c.note ? ` · <i>${esc(c.note)}</i>` : ''}</div>
      ${c.found_by && c.status !== 'procurando' ? `<div class="lsub found-t"><b>Achada por ${esc(nick(c.found_by))}</b>${c.found_note ? ': ' + esc(c.found_note) : ''}</div>` : ''}</div>
    ${statusTag(c)}
    <div class="lacts">${acts}</div></div>`;
}
const block = cards => st.view === 'lista' ? `<div class="rows">${cards.map(lrow).join('')}</div>` : `<div class="sheet">${cards.map(slot).join('')}</div>`;
function slot(c) {
  const back = st.flip[c.id] && safeImg(c.img_back);
  const src = back || safeImg(c.img);
  const fin = finTxt(c.finish);
  const acts = st.selMode ? '' : actions(c), pickable = selectable(c);
  return `<article class="slot ${c.status}${pickable ? ' pickable' : ''}${st.sel.has(c.id) ? ' picked' : ''}" data-id="${esc(c.id)}">
    <div class="pocket">${checkMark(c)}<button class="art" data-a="${pickable ? 'pick' : 'zoom'}" aria-label="${pickable ? (st.sel.has(c.id) ? 'Desmarcar ' : 'Selecionar ') + esc(title(c)) : 'Ver ' + esc(title(c)) + ' maior'}"${pickable ? ` aria-pressed="${st.sel.has(c.id)}"` : ''}>${src ? `<img src="${esc(src)}" alt="${esc(title(c))}, ${esc(c.set_name || c.set_code)}" loading="lazy">` : `<span class="alt">${esc(title(c))}</span>`}${fin ? '<span class="foil"></span>' : ''}${c.status === 'ok' ? '<span class="stamp">Resolvida</span>' : ''}</button>
      ${c.qty > 1 ? `<span class="qty">${c.qty}×</span>` : ''}${safeImg(c.img_back) ? `<button class="flip" data-a="flip" aria-label="Virar a carta" title="Virar">⟲</button>` : ''}</div>
    <div class="tag"><h3>${esc(title(c))}${fin ? `<span class="pill f">${fin}</span>` : ''}</h3>
      <div class="set">${c.any_print ? '<b class="any">Qualquer edição</b>' : `<b>${esc(where(c))}</b> · ${esc(c.set_name || '')}${c.lang && c.lang !== 'en' ? ' · ' + esc(c.lang.toUpperCase()) : ''}`}</div>
      ${st.group !== 'pessoa' ? `<div class="for">Para <b>${esc(nick(c.user_id))}</b></div>` : ''}
      ${c.note ? `<div class="obs">${esc(c.note)}</div>` : ''}
      ${c.found_by && c.status !== 'procurando' ? `<div class="found"><b>Achada por ${esc(nick(c.found_by))}</b>${c.found_note ? ': ' + esc(c.found_note) : ''}</div>` : ''}
      ${acts ? `<div class="acts">${acts}</div>` : ''}</div></article>`;
}

/* ---------- ações ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-tab],[data-view],[data-a]'); if (!t) return;
  if (t.dataset.view) { st.view = t.dataset.view; savePrefs(); renderBar(); renderMain(); return; }
  if (t.dataset.tab) { st.tab = t.dataset.tab; renderBar(); renderMain(); return; }
  const id = t.closest('[data-id]')?.dataset.id, c = st.cards.find(x => x.id === id);
  const a = t.dataset.a;
  if (a.startsWith('ad-')) return;
  switch (a) {
    case 'close': return close();
    case 'selMode': st.selMode = !st.selMode; st.sel.clear(); if (st.selMode && st.tab !== 'todas' && !st.cards.some(c => mine(c) && (c.status === st.tab))) st.tab = 'todas'; renderBar(); renderMain(); if (st.selMode) toast('Toque nas suas cartas para selecionar'); return;
    case 'pick': if (c && selectable(c)) { st.sel.has(c.id) ? st.sel.delete(c.id) : st.sel.add(c.id); renderMain(); } return;
    case 'selAll': for (const x of visible()) if (mine(x)) st.sel.add(x.id); return renderMain();
    case 'selNone': st.sel.clear(); return renderMain();
    case 'bulk': return bulk(t.dataset.op);
    case 'gtoggle': { const g = t.dataset.g; st.closed.has(g) ? st.closed.delete(g) : st.closed.add(g); savePrefs(); renderMain(); return document.querySelector(`[data-g="${CSS.escape(g)}"]`)?.focus(); }
    case 'closeAll': { for (const c of visible()) st.closed.add(c.user_id); savePrefs(); return renderMain(); }
    case 'openAll': { st.closed.clear(); savePrefs(); return renderMain(); }
    case 'reload': return load();
    case 'login': return authModal('in');
    case 'authSwap': return authModal(t.dataset.mode, st.after);
    case 'logout': { const tk = st.token; logoutLocal(); if (tk) rpc('mtg_logout', { p_token: tk }).catch(() => {}); return toast('Você saiu'); }
    case 'account': return accountModal();
    case 'add': return need(addModal);
    case 'share': return shareModal();
    case 'zoom': return c && zoomModal(c);
    case 'flip': st.flip[id] = !st.flip[id]; if (st.modal?.dataset.zoom === id) zoomModal(c); return renderMain();
    case 'found': return c && need(() => foundModal(c));
    case 'ok': return c && call('mtg_set_status', { p_id: c.id, p_status: 'ok' }, 'Marcada como resolvida').catch(() => {});
    case 'undo': return c && call('mtg_set_status', { p_id: c.id, p_status: 'procurando' }, 'Voltou para "procurando"').catch(() => {});
    case 'edit': return c && editModal(c);
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'q') { st.q = e.target.value; renderMain(); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'group') { st.group = e.target.value; renderMain(); }
  if (e.target.id === 'mine') { st.mine = e.target.checked; renderMain(); }
});

function authModal(mode, then) {
  st.after = then || null;
  const up = mode === 'up';
  const m = modal(`<form id="auth" data-mode="${mode}"><h2>${up ? 'Criar cadastro' : 'Entrar'}</h2>
    <p class="mute">${up ? 'Sem e-mail: só um usuário e uma senha. Se esquecer a senha, o organizador troca para você.' : 'Entre para adicionar cartas e avisar quando achar a de alguém.'}</p>
    <div class="switch tabs"><button type="button" class="${up ? '' : 'on'}" data-a="authSwap" data-mode="in">Já tenho cadastro</button><button type="button" class="${up ? 'on' : ''}" data-a="authSwap" data-mode="up">Sou novo aqui</button></div>
    <label for="au">Usuário</label><input id="au" name="u" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="20" placeholder="ex.: luis.mtg" autofocus>
    ${up ? `<label for="an">Como o grupo te conhece</label><input id="an" name="n" maxlength="40" placeholder="Nome ou apelido" required>` : ''}
    <label for="ap">Senha</label><input id="ap" name="p" type="password" autocomplete="${up ? 'new-password' : 'current-password'}" required minlength="${up ? 6 : 1}" maxlength="72">
    <label class="chk"><input type="checkbox" id="showp"> Mostrar senha</label>
    <p class="note err" hidden></p>
    <div class="foot"><button type="button" class="btn" data-a="close">Cancelar</button><button class="btn pri">${up ? 'Cadastrar' : 'Entrar'}</button></div></form>`);
  m.querySelector('#showp').onchange = e => { m.querySelector('#ap').type = e.target.checked ? 'text' : 'password'; };
  if (up) m.querySelector('#au').oninput = e => { const v = e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''); if (v !== e.target.value) e.target.value = v; };
  m.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, btn = f.querySelector('.pri'), err = f.querySelector('.err');
    const u = f.u.value.trim().toLowerCase(), p = f.p.value, n = up ? f.n.value.trim() : '';
    btn.disabled = true; err.hidden = true;
    try {
      const r = up ? await rpc('mtg_signup', { p_user: u, p_nick: n, p_pass: p }) : await rpc('mtg_login', { p_user: u, p_pass: p });
      setSession(r); close(); toast(up ? `Cadastro feito. Bem-vindo, ${r.user.nick}!` : `Olá, ${r.user.nick}!`);
      renderAll(); load();
      const next = st.after; st.after = null; if (next) next();
    } catch (x) { err.textContent = errMsg(x); err.hidden = false; btn.disabled = false; }
  };
}

function accountModal() {
  const adm = st.me?.is_admin;
  const m = modal(`<h2>Sua conta</h2><p class="mute">Usuário <b>@${esc(st.me.username)}</b></p>
    <form id="fNick"><label for="nn">Como o grupo te conhece</label><div class="row"><input id="nn" maxlength="40" value="${esc(st.me.nick)}" style="flex:1 1 200px"><button class="btn">Salvar</button></div></form>
    <form id="fPass"><label for="po">Trocar senha</label><input id="po" type="password" placeholder="Senha atual" autocomplete="current-password" required>
      <div class="row" style="margin-top:8px"><input id="pn" type="password" placeholder="Senha nova (6+)" autocomplete="new-password" minlength="6" required style="flex:1 1 200px"><button class="btn">Trocar</button></div></form>
    ${adm ? `<h3 style="font-size:20px;margin-top:22px">Organizador</h3>
    <form id="fReset"><label for="ru">Trocar a senha de alguém que esqueceu</label><div class="row"><input id="ru" placeholder="usuário" autocapitalize="none" required style="flex:1 1 140px"><input id="rp" placeholder="senha nova" minlength="6" required style="flex:1 1 140px"><button class="btn">Trocar</button></div></form>
    <label>Limpeza</label><button class="btn danger" data-a="ad-clear" type="button">Apagar todas as cartas resolvidas</button>` : ''}
    <div class="foot"><button class="btn" data-a="close" autofocus>Fechar</button></div>`);
  m.querySelector('#fNick').onsubmit = e => { e.preventDefault(); call('mtg_set_nick', { p_nick: m.querySelector('#nn').value }, 'Apelido salvo').then(() => { st.me.nick = m.querySelector('#nn').value.trim(); renderTop(); }).catch(() => {}); };
  m.querySelector('#fPass').onsubmit = e => { e.preventDefault(); call('mtg_change_password', { p_old: m.querySelector('#po').value, p_new: m.querySelector('#pn').value }, 'Senha trocada').then(() => e.target.reset()).catch(() => {}); };
  if (adm) {
    m.querySelector('#fReset').onsubmit = e => { e.preventDefault(); call('mtg_admin_reset', { p_user: m.querySelector('#ru').value, p_new: m.querySelector('#rp').value }, 'Senha trocada. Avise a pessoa.').then(() => e.target.reset()).catch(() => {}); };
    m.querySelector('[data-a=ad-clear]').onclick = () => { const n = st.cards.filter(c => c.status === 'ok').length; confirmBox(`Isso apaga ${n} ${n === 1 ? 'carta resolvida' : 'cartas resolvidas'} da lista, de todo mundo.`, 'Apagar', () => call('mtg_clear_done', {}, 'Resolvidas apagadas').catch(() => {})); };
  }
}

function foundModal(c) {
  const m = modal(`<form><h2>Achei!</h2><p>Avise <b>${esc(nick(c.user_id))}</b> que você encontrou <b>${esc(title(c))}</b> (${esc(where(c))}${finTxt(c.finish) ? ', ' + finTxt(c.finish) : ''}).</p>
    <label for="fn">Onde está e quanto custa? (opcional)</label><input id="fn" maxlength="200" placeholder="Ex.: estande da entrada, mesa 12, R$ 25" autofocus>
    <div class="foot"><button type="button" class="btn" data-a="close">Cancelar</button><button class="btn gold">Avisar</button></div></form>`);
  m.querySelector('form').onsubmit = e => { e.preventDefault(); const note = m.querySelector('#fn').value; close(); call('mtg_set_status', { p_id: c.id, p_status: 'achada', p_note: note }, `Avisado! ${nick(c.user_id)} vai ver na lista.`).catch(() => {}); };
}

function editModal(c) {
  let fin = c.finish;
  const m = modal(`<form><h2>Editar</h2><div class="chosen"><img src="${esc(safeImg(c.img))}" alt=""><div>
    <p style="margin:0"><b>${esc(title(c))}</b><br><span class="mute">${esc(c.set_name || '')} · ${esc(String(c.set_code).toUpperCase())} #${esc(c.number)}</span></p>
    <label class="chk"><input type="checkbox" id="eany" ${c.any_print ? 'checked' : ''}> Qualquer impressão serve</label>
    <label>Acabamento</label><div class="seg">${['nonfoil', 'foil', 'etched'].map(f => `<button type="button" data-f="${f}" class="${fin === f ? 'on' : ''}">${f === 'nonfoil' ? 'Normal' : finTxt(f)}</button>`).join('')}</div>
    <label for="eq">Quantidade</label><input id="eq" type="number" min="1" max="99" value="${c.qty}" inputmode="numeric">
    <label for="eo">Observação</label><input id="eo" maxlength="200" value="${esc(c.note || '')}" placeholder="Idioma, estado, preço máximo…"></div></div>
    <div class="foot"><button type="button" class="btn danger" data-a="ad-del" style="margin-right:auto">Excluir</button><button type="button" class="btn" data-a="close">Cancelar</button><button class="btn pri">Salvar</button></div></form>`);
  m.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { fin = b.dataset.f; m.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); });
  m.querySelector('[data-a=ad-del]').onclick = () => confirmBox(`Tirar ${title(c)} da lista?`, 'Excluir', () => call('mtg_delete_card', { p_id: c.id }, 'Carta excluída').catch(() => {}));
  m.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const qty = Math.max(1, Math.min(99, parseInt(m.querySelector('#eq').value, 10) || 1));
    close(); call('mtg_edit_card', { p_id: c.id, p: { qty, finish: fin, note: m.querySelector('#eo').value, any_print: m.querySelector('#eany').checked } }, 'Salvo').catch(() => {});
  };
}

function zoomModal(c) {
  const back = st.flip[c.id] && safeImg(c.img_back), src = back || safeImg(c.img), uri = safeUri(c.uri);
  const m = modal(`<div class="zoom">${src ? `<img src="${esc(size(src, 'large'))}" alt="${esc(title(c))}">` : ''}
    <p style="margin:0;text-align:center"><b>${esc(title(c))}</b><br><span class="mute">${c.any_print ? 'Qualquer edição serve (imagem ilustrativa)' : esc(c.set_name || '') + ' · ' + esc(where(c))}${finTxt(c.finish) ? ' · ' + finTxt(c.finish) : ''} · para ${esc(nick(c.user_id))}</span></p>
    <div class="row" style="justify-content:center">${safeImg(c.img_back) ? `<button class="btn" data-id="${esc(c.id)}" data-a="flip">Virar</button>` : ''}${uri ? `<a class="btn" href="${esc(uri)}" target="_blank" rel="noopener">Ver no Scryfall</a>` : ''}<button class="btn pri" data-a="close" autofocus>Fechar</button></div></div>`, 'wide');
  m.dataset.zoom = c.id;
}

function shareModal() {
  let only = st.mine && st.me;
  const m = modal(`<h2>Texto para o WhatsApp</h2><p class="mute">As cartas que ainda estão sendo procuradas, por pessoa, com o link da lista.</p>
    ${st.me ? `<div class="seg"><button type="button" data-s="all">De todo mundo</button><button type="button" data-s="me">Só as minhas</button></div>` : ''}
    <textarea class="out" id="out" readonly aria-label="Texto"></textarea>
    <div class="foot"><button class="btn" data-a="close">Fechar</button><a class="btn" id="wa" target="_blank" rel="noopener">Abrir no WhatsApp</a><button class="btn pri" id="cp" autofocus>Copiar texto</button></div>`, 'wide');
  const draw = () => {
    m.querySelectorAll('[data-s]').forEach(b => b.classList.toggle('on', (b.dataset.s === 'me') === !!only));
    const cards = st.cards.filter(c => c.status === 'procurando' && (!only || c.user_id === st.me.id));
    const g = {}; for (const c of cards) (g[c.user_id] ||= []).push(c);
    const url = location.href.split('#')[0];
    let t = `*${CFG.evento || 'Caça às cartas'}*: cartas que ainda procuramos\n${url}\n`;
    for (const id of Object.keys(g).sort((a, b) => nick(a).localeCompare(nick(b)))) {
      t += `\n*${nick(id)}*\n`;
      for (const c of g[id].sort(byName)) t += `• ${c.qty}x ${title(c)} (${where(c)})${finTxt(c.finish) ? ' ' + finTxt(c.finish) : ''}${c.note ? ' · ' + c.note : ''}\n`;
    }
    if (!cards.length) t += '\nNenhuma carta pendente.';
    m.querySelector('#out').value = t;
    m.querySelector('#wa').href = 'https://wa.me/?text=' + encodeURIComponent(t.slice(0, 6000));
  };
  m.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { only = b.dataset.s === 'me'; draw(); });
  m.querySelector('#cp').onclick = () => copy(m.querySelector('#out').value);
  draw();
}

/* ---------- adicionar cartas: uma por vez ou lista colada ---------- */
// Scryfall pede no máximo ~10 consultas por segundo: todas passam por esta fila
let sfNext = 0;
async function sf(path, opts = {}) {
  const now = Date.now(), wait = sfNext - now; sfNext = Math.max(now, sfNext) + 100;
  if (wait > 0) await sleep(wait);
  const r = await fetch(path.startsWith('http') ? path : SF + path, { ...opts, headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('scryfall ' + r.status);
  return r.json();
}
const pinfo = c => {
  const f0 = c.card_faces?.[0], f1 = c.card_faces?.[1], iu = c.image_uris || f0?.image_uris || {};
  const fx = c.frame_effects || [], v = [];
  if (c.border_color === 'borderless') v.push('sem borda');
  if (fx.includes('showcase')) v.push('showcase');
  if (fx.includes('extendedart')) v.push('arte estendida');
  if (c.full_art) v.push('arte cheia');
  if (c.promo) v.push('promo');
  if (c.lang && c.lang !== 'en') v.push(c.lang.toUpperCase());
  return { scryfall_id: c.id, name: c.name, printed_name: c.printed_name || f0?.printed_name || '', set_code: c.set, set_name: c.set_name, number: c.collector_number,
    lang: c.lang || 'en', rarity: c.rarity || '', img: iu.normal || '', img_back: (!c.image_uris && f1?.image_uris?.normal) || '', uri: (c.scryfall_uri || '').split('?')[0],
    finishes: c.finishes?.length ? c.finishes : ['nonfoil'], year: (c.released_at || '').slice(0, 4), variant: v.join(' · ') };
};
// para "qualquer impressão": ilustra com a impressão mais recente sem arte especial
const plainPrint = ps => ps.find(p => !p.variant) || ps[0];
const payload = (p, extra) => { const { finishes, year, variant, ...card } = p; return { ...card, ...extra }; };
const anyFinishes = ['nonfoil', 'foil'];

function addModal(tab = 'one') {
  const m = modal(`<h2>Adicionar cartas</h2>
    <div class="switch tabs" role="tablist"><button type="button" role="tab" data-t="one" class="${tab === 'one' ? 'on' : ''}">Uma carta</button><button type="button" role="tab" data-t="list" class="${tab === 'list' ? 'on' : ''}">Colar lista</button></div>
    <div id="addBody"></div><div class="foot"><button class="btn" data-a="close">Fechar</button></div>`, 'wide');
  m.querySelectorAll('[data-t]').forEach(b => b.onclick = () => addModal(b.dataset.t));
  (tab === 'list' ? listTab : oneTab)(m.querySelector('#addBody'), m);
}

function oneTab(body, m) {
  const ad = { name: null, prints: [], multi: false, pick: null, any: false, finish: 'nonfoil', seq: 0 };
  body.innerHTML = `<form id="acf" autocomplete="off"><label for="acq">Nome da carta, em inglês</label><input id="acq" type="search" placeholder="Ex.: Lightning Bolt" autofocus spellcheck="false" autocapitalize="none">
    <p class="mute" style="margin:6px 0 0">Também dá para colar o link da carta no Scryfall, ou digitar coleção e número (ex.: <b>m10 146</b>). Para nomes em português, aperte Enter.</p></form>
    <ul class="ac" id="acl" hidden></ul><div id="acp"></div><div id="acc"></div>`;
  const q = body.querySelector('#acq'), list = body.querySelector('#acl'), pr = body.querySelector('#acp'), ch = body.querySelector('#acc');
  let deb;
  const showList = names => {
    list.hidden = !names.length;
    list.innerHTML = names.map(n => `<li><button type="button" data-n="${esc(n)}">${esc(n)}</button></li>`).join('');
    list.querySelectorAll('button').forEach(b => b.onclick = () => choose(b.dataset.n));
  };
  q.oninput = () => {
    clearTimeout(deb); const v = q.value.trim(), my = ++ad.seq;
    if (v.length < 2) return showList([]);
    deb = setTimeout(async () => {
      try { const r = await sf('/cards/autocomplete?q=' + encodeURIComponent(v)); if (my === ad.seq) showList((r?.data || []).slice(0, 12)); } catch {}
    }, 220);
  };
  body.querySelector('#acf').onsubmit = async e => {
    e.preventDefault(); const v = q.value.trim(); if (!v) return;
    ad.seq++;
    const link = v.match(/scryfall\.com\/card\/([a-z0-9]+)\/([^/?#\s]+)(?:\/([a-z]{2,3})(?=[/?#]|$))?/i);
    const sn = v.match(/^([a-z0-9]{2,6})\s*[\s/#]\s*(\d+[a-z★†]*)$/i);
    try {
      if (link || sn) {
        const [set, num, lang] = link ? [link[1], decodeURIComponent(link[2]), link[3]] : [sn[1], sn[2]];
        const c = await sf(`/cards/${encodeURIComponent(set.toLowerCase())}/${encodeURIComponent(num)}${lang ? '/' + lang : ''}`);
        if (c) { if (lang && lang !== 'en') ad.multi = true; await choose(c.name, pinfo(c)); return; }
        if (link) return toast('Não achei esse link no Scryfall.');
      }
      const c = await findByName(v);
      if (c) return choose(c.name);
      toast('Não achei essa carta. Confira o nome.');
    } catch { toast('O Scryfall não respondeu. Tente de novo.'); }
  };
  async function choose(name, preset) {
    ad.name = name; ad.pick = null; ad.any = false; showList([]); q.value = name; ch.innerHTML = '';
    await loadPrints();
    if (preset) pick(preset, false);
  }
  async function loadPrints() {
    const my = ++ad.seq, front = ad.name.split(' // ')[0];
    pr.innerHTML = `<p class="mute">Buscando as impressões de ${esc(ad.name)}…</p>`;
    let url = SF + '/cards/search?' + new URLSearchParams({ q: `!"${front}"`, unique: 'prints', order: 'released', dir: 'desc', include_extras: 'true', include_variations: 'true', include_multilingual: ad.multi ? 'true' : 'false' });
    const out = [];
    try { for (let i = 0; i < 5 && url; i++) { const j = await sf(url); if (!j) break; out.push(...j.data); url = j.has_more ? j.next_page : null; } }
    catch { if (my === ad.seq) pr.innerHTML = `<p class="note">O Scryfall não respondeu. Tente de novo.</p>`; return; }
    if (my !== ad.seq) return;
    ad.prints = out.map(pinfo).filter(p => p.img);
    drawPrints('');
  }
  function drawPrints(filter) {
    const f = norm(filter);
    const ps = ad.prints.filter(p => !f || norm(`${p.set_name} ${p.set_code} ${p.number} ${p.year} ${p.variant}`).includes(f));
    const keepFocus = document.activeElement?.id === 'pf', plain = plainPrint(ad.prints);
    pr.innerHTML = `<h3 style="font-size:20px;margin-top:18px">Qual impressão? <span class="mute" style="font:500 14px Inter,sans-serif">${ad.prints.length} ${ad.prints.length === 1 ? 'opção' : 'opções'}</span></h3>
      <div class="row" style="margin-top:8px"><input id="pf" type="search" placeholder="Filtrar por coleção, ano ou número" value="${esc(filter)}" style="flex:1 1 220px">
      <label class="chk"><input type="checkbox" id="pm" ${ad.multi ? 'checked' : ''}> Outros idiomas</label></div>
      <div class="prints">${plain ? `<button type="button" class="pick anyp ${ad.any ? 'on' : ''}" data-any><img src="${esc(size(safeImg(plain.img), 'small'))}" alt="" loading="lazy"><span><b>Qualquer impressão</b>Serve qualquer edição; a imagem só ilustra</span></button>` : ''}
      ${ps.map(p => `<button type="button" class="pick ${!ad.any && ad.pick?.scryfall_id === p.scryfall_id ? 'on' : ''}" data-i="${ad.prints.indexOf(p)}"><img src="${esc(size(safeImg(p.img), 'small'))}" alt="${esc(p.set_name)}" loading="lazy"><span><b>${esc(p.set_name)}</b>${esc(p.set_code.toUpperCase())} #${esc(p.number)} · ${esc(p.year)}${p.variant ? '<br>' + esc(p.variant) : ''}</span></button>`).join('') || '<p class="mute">Nenhuma impressão com esse filtro.</p>'}</div>`;
    const pf = pr.querySelector('#pf'); pf.oninput = () => drawPrints(pf.value);
    if (keepFocus) { pf.focus(); pf.setSelectionRange(pf.value.length, pf.value.length); }
    pr.querySelector('#pm').onchange = e => { ad.multi = e.target.checked; loadPrints(); };
    pr.querySelectorAll('.pick[data-i]').forEach(b => b.onclick = () => pick(ad.prints[+b.dataset.i], false));
    const ap = pr.querySelector('[data-any]'); if (ap) ap.onclick = () => pick(plain, true);
  }
  function pick(p, any) {
    if (!p) return;
    if (!ad.prints.some(x => x.scryfall_id === p.scryfall_id)) ad.prints.unshift(p);
    ad.pick = p; ad.any = any;
    const fins = any ? anyFinishes : p.finishes;
    ad.finish = fins.includes('nonfoil') ? 'nonfoil' : fins[0];
    pr.querySelectorAll('.pick').forEach(b => b.classList.toggle('on', b.hasAttribute('data-any') ? any : !any && ad.prints[+b.dataset.i]?.scryfall_id === p.scryfall_id));
    ch.innerHTML = `<form id="acs" style="margin-top:20px;border-top:1px solid var(--line);padding-top:18px"><div class="chosen"><img src="${esc(safeImg(p.img))}" alt="${esc(p.name)}"><div>
      <p style="margin:0"><b>${esc(any ? p.name : p.printed_name || p.name)}</b><br><span class="mute">${any ? 'Qualquer edição serve' : `${esc(p.set_name)} · ${esc(p.set_code.toUpperCase())} #${esc(p.number)} · ${esc(p.year)}${p.variant ? ' · ' + esc(p.variant) : ''}`}</span></p>
      <label>Acabamento</label><div class="seg">${fins.map(f => `<button type="button" data-f="${esc(f)}" class="${ad.finish === f ? 'on' : ''}">${f === 'nonfoil' ? 'Normal' : esc(finTxt(f) || f)}</button>`).join('')}</div>
      <label for="aq">Quantidade</label><input id="aq" type="number" min="1" max="99" value="1" inputmode="numeric">
      <label for="ao">Observação (opcional)</label><input id="ao" maxlength="200" placeholder="Idioma, estado, preço máximo…">
      <div class="row" style="margin-top:16px"><button class="btn pri">Adicionar à minha lista</button></div></div></div></form>`;
    ch.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { ad.finish = b.dataset.f; ch.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); });
    ch.querySelector('#acs').onsubmit = async e => {
      e.preventDefault(); const btn = e.target.querySelector('.pri'); btn.disabled = true;
      const qty = Math.max(1, Math.min(99, parseInt(ch.querySelector('#aq').value, 10) || 1));
      try {
        await rpc('mtg_add_cards', { p_token: st.token, p: [payload(p, { finish: ad.finish, qty, note: ch.querySelector('#ao').value, any_print: any })] });
        toast(`${p.name} entrou na sua lista. Pode adicionar outra.`); load();
        // só limpa se a pessoa ainda não começou a escolher outra carta enquanto salvava
        if (ad.pick === p && m.isConnected) { ad.seq++; ad.name = null; ad.pick = null; ad.prints = []; pr.innerHTML = ''; ch.innerHTML = ''; q.value = ''; q.focus(); }
      } catch (x) { toast(errMsg(x)); btn.disabled = false; }
    };
    ch.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
  }
}

// Nome em inglês, português ou outro idioma → carta do Scryfall (qualquer impressão)
async function findByName(name, set) {
  const n = front(name).replace(/"/g, '');
  try { const s = await sf('/cards/search?' + new URLSearchParams({ q: `!"${n}" lang:any${set ? ' s:' + set : ''}`, include_multilingual: 'true', unique: 'prints' })); if (s?.data?.length) return s.data[0]; } catch {}
  return sf('/cards/named?' + new URLSearchParams({ fuzzy: name, ...(set ? { set } : {}) }));
}

/* Lista colada: formato LigaMagic ("4 Nome", "1 Nome [SIGLA]") e também Arena/Moxfield ("4 Nome (SET) 123 *F*") */
function parseList(txt) {
  const out = [];
  for (const raw of txt.split(/\r?\n/)) {
    let s = raw.trim();
    if (!s || /^(\/\/|#)/.test(s)) continue;
    if (/^(deck|main\s*deck|maindeck|sideboard|side|commander|comandante|maybeboard|talvez|companion|companheiro|reserva|deck principal|about|name .*)\s*:?$/i.test(s)) continue;
    s = s.replace(/^SB:\s*/i, '');
    let finish = 'nonfoil';
    if (/\*E\*|\betched\b/i.test(s)) finish = 'etched'; else if (/\*F\*|\bfoil\b/i.test(s)) finish = 'foil';
    s = s.replace(/\*[FE]\*|\(\s*foil\s*\)|\[\s*foil\s*\]|\bfoil\b|\betched\b/ig, ' ').replace(/\s+/g, ' ').trim();
    let qty = 1; const mq = s.match(/^(\d{1,3})\s*x?\s+(.+)$/i); if (mq) { qty = +mq[1]; s = mq[2]; }
    let set = '', num = '';
    const mb = s.match(/^(.*?)\s*\[([A-Za-z0-9]{2,6})\]\s*(\d[\w★†-]*)?$/);
    const mp = s.match(/^(.*?)\s*\(([A-Za-z0-9]{2,6})\)\s*(\d[\w★†-]*)?$/);
    if (mb) { s = mb[1]; set = mb[2]; num = mb[3] || ''; }
    else if (mp && (/^[A-Z0-9]+$/.test(mp[2]) || mp[3])) { s = mp[1]; set = mp[2]; num = mp[3] || ''; }
    let alt = '';
    if (!s.includes(' // ')) { const ma = s.match(/^(.*?)\s*\(([^)]{3,})\)$/) || s.match(/^(.*?)\s+\/\s+(.+)$/); if (ma) { s = ma[1]; alt = ma[2]; } }
    s = s.trim(); if (!s) continue;
    out.push({ raw: raw.trim(), qty: Math.min(99, Math.max(1, qty)), name: s, alt: alt.trim(), set: set.toLowerCase(), num, finish });
  }
  return out;
}
const front = n => String(n || '').split(' // ')[0].trim();
const sameName = (c, n) => [c.name, ...(c.card_faces || []).map(f => f.name)].some(x => norm(x) === norm(n));

const facesPrinted = c => [c.printed_name, ...(c.card_faces || []).map(f => f.printed_name)].filter(Boolean);
async function collect(ids) { // /cards/collection em blocos de 75
  const out = [];
  for (let i = 0; i < ids.length; i += 75) { const r = await sf('/cards/collection', { method: 'POST', body: JSON.stringify({ identifiers: ids.slice(i, i + 75) }) }); out.push(...(r?.data || [])); }
  return out;
}
async function resolveList(items, useSet, progress) {
  const wantSet = it => useSet && it.set;
  // 1) nomes em inglês, de uma vez
  progress('Procurando os nomes em inglês…');
  const found = await collect(items.map(it => wantSet(it) && it.num ? { set: it.set, collector_number: it.num } : wantSet(it) ? { name: front(it.name), set: it.set } : { name: front(it.name) }));
  for (const c of found) for (const it of items) {
    if (!it.card && (wantSet(it) && it.num ? c.set === it.set && c.collector_number === it.num : sameName(c, front(it.name)) && (!wantSet(it) || c.set === it.set))) it.card = c;
  }
  // 2) nomes em português: até 25 por consulta ("lang:pt (!"A" or !"B" …)")
  let rest = items.filter(it => !it.card);
  const cands = [...new Set(rest.flatMap(it => [it.name, it.alt]).filter(Boolean).map(n => front(n).replace(/"/g, '')))];
  const en = new Map(); // nome impresso (sem acento) → nome em inglês
  for (let i = 0; i < cands.length; i += 25) {
    progress(`Procurando os nomes em português… ${Math.min(cands.length, i + 25)} de ${cands.length}`);
    let url = SF + '/cards/search?' + new URLSearchParams({ q: 'lang:pt (' + cands.slice(i, i + 25).map(n => `!"${n}"`).join(' or ') + ')', include_multilingual: 'true', unique: 'cards' });
    while (url) { const j = await sf(url); for (const c of j?.data || []) for (const pn of facesPrinted(c)) en.set(norm(pn), c.name); url = j?.has_more ? j.next_page : null; }
  }
  for (const it of rest) { const hit = [it.name, it.alt].filter(Boolean).map(n => en.get(norm(front(n)))).find(Boolean); if (hit) it.en = hit; }
  // 3) o que nem assim apareceu: busca aproximada, uma por linha (erros de digitação, outros idiomas)
  const fuzzy = rest.filter(it => !it.en);
  for (const [k, it] of fuzzy.entries()) {
    progress(`Conferindo nomes parecidos… ${k + 1} de ${fuzzy.length}`);
    for (const cand of [it.name, it.alt].filter(Boolean)) { try { const c = await findByName(cand); if (c) { it.en = c.name; break; } } catch {} }
  }
  // 4) imagem em inglês para quem foi achado pelo nome traduzido: da edição pedida, se houver
  const tr = rest.filter(it => it.en);
  if (tr.length) {
    progress('Buscando as imagens…');
    const withSet = tr.filter(wantSet), noSet = tr.filter(it => !wantSet(it));
    for (const c of await collect(withSet.map(it => ({ name: front(it.en), set: it.set })))) { const it = withSet.find(it => !it.card && sameName(c, front(it.en)) && c.set === it.set); if (it) it.card = c; }
    for (const it of withSet) if (!it.card) { it.setMiss = true; noSet.push(it); }
    for (const c of await collect(noSet.map(it => ({ name: front(it.en) })))) { for (const it of noSet) if (!it.card && sameName(c, front(it.en))) it.card = c; }
  }
  for (const it of items) it.any = !(wantSet(it) && it.card && !it.setMiss && it.card.set === it.set);
  return items;
}

function listTab(body) {
  body.innerHTML = `<p class="mute" style="margin-top:4px">Cole a lista como ela vem do LigaMagic (ou Moxfield, Arena): uma carta por linha, com a quantidade na frente. Nomes em português ou inglês.</p>
    <textarea id="lt" class="out" style="min-height:180px" placeholder="4 Contramágica&#10;2 Lightning Bolt [M10]&#10;1 Sol Ring (C21) 263&#10;1 Espadas em Arados *F*" aria-label="Lista de cartas" autofocus></textarea>
    <label class="chk"><input type="checkbox" id="lset" checked> Respeitar a edição quando a linha tiver a sigla</label>
    <p class="mute" style="margin:0">As linhas sem sigla entram como <b>qualquer impressão</b>.</p>
    <div class="row" style="margin-top:12px"><button type="button" class="btn pri" id="lgo">Conferir a lista</button></div><div id="lres"></div>`;
  const res = body.querySelector('#lres'), go = body.querySelector('#lgo');
  let items = [];
  go.onclick = async () => {
    items = parseList(body.querySelector('#lt').value);
    if (!items.length) return toast('Cole pelo menos uma carta.');
    if (items.length > 200) return toast(ERR.lista_grande);
    go.disabled = true;
    res.innerHTML = `<p class="mute" id="lprog">Procurando as cartas…</p>`;
    const t0 = Date.now();
    try { await resolveList(items, body.querySelector('#lset').checked, msg => { const p = res.querySelector('#lprog'); if (p) p.textContent = msg; }); st.lastImportMs = Date.now() - t0; }
    catch { go.disabled = false; res.innerHTML = '<p class="note">O Scryfall não respondeu. Tente de novo em instantes.</p>'; return; }
    go.disabled = false; draw();
  };
  function merged() {
    const g = new Map();
    for (const it of items) {
      if (!it.card) continue;
      const k = (it.any ? 'any:' + (it.card.oracle_id || it.card.name) : it.card.id) + '|' + it.finish;
      const prev = g.get(k);
      if (prev) prev.qty = Math.min(99, prev.qty + it.qty); else g.set(k, { ...it });
    }
    return [...g.values()];
  }
  function draw() {
    const ok = items.filter(it => it.card), bad = items.filter(it => !it.card), list = merged();
    res.innerHTML = `<h3 style="font-size:20px;margin-top:18px">${ok.length} ${ok.length === 1 ? 'linha encontrada' : 'linhas encontradas'}${bad.length ? ` · <span style="color:var(--red2)">${bad.length} sem resultado</span>` : ''}</h3>
      <p class="mute" style="margin:4px 0 0">Toque em "qualquer edição" ou na edição para alternar. Linhas repetidas viram uma só, somando as quantidades.</p>
      <div class="ilist">${items.map((it, i) => it.card ? row(it, i) : `<div class="irow bad"><span class="ph"></span><div><div class="nm">${esc(it.raw)}</div><div class="sub">Não encontrei essa carta. Confira o nome.</div></div><span></span><button type="button" class="x" data-del="${i}" aria-label="Tirar da lista">×</button></div>`).join('')}</div>
      <div class="row" style="margin-top:14px"><button type="button" class="btn pri" id="limp" ${list.length ? '' : 'disabled'}>Adicionar ${list.length} ${list.length === 1 ? 'carta' : 'cartas'} à minha lista</button></div>`;
    res.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { items.splice(+b.dataset.del, 1); draw(); });
    res.querySelectorAll('[data-tog]').forEach(b => b.onclick = () => { const it = items[+b.dataset.tog]; it.any = !it.any; draw(); });
    const imp = res.querySelector('#limp');
    imp.onclick = async () => {
      imp.disabled = true;
      const rows = merged().map(it => payload(pinfo(it.card), { finish: it.finish, qty: it.qty, any_print: it.any }));
      try { await rpc('mtg_add_cards', { p_token: st.token, p: rows }); close(); toast(`${rows.length} ${rows.length === 1 ? 'carta adicionada' : 'cartas adicionadas'} à sua lista`); load(); }
      catch (x) { toast(errMsg(x)); imp.disabled = false; }
    };
  }
  function row(it, i) {
    const p = pinfo(it.card);
    const ed = it.any ? 'Qualquer edição' : `${p.set_name} · ${p.set_code.toUpperCase()} #${p.number}`;
    return `<div class="irow"><img src="${esc(size(safeImg(p.img), 'small'))}" alt="" loading="lazy"><div><div class="nm">${esc(p.name)}${finTxt(it.finish) ? `<span class="pill f">${finTxt(it.finish)}</span>` : ''}</div>
      <div class="sub"><button type="button" class="tog ${it.any ? 'any' : ''}" data-tog="${i}">${esc(ed)}</button>${it.setMiss ? ' · edição da lista não encontrada' : ''}${norm(it.name) !== norm(p.name) ? ` · da linha "${esc(it.name)}"` : ''}</div></div>
      <span class="q">${it.qty}×</span><button type="button" class="x" data-del="${i}" aria-label="Tirar da lista">×</button></div>`;
  }
}

init();
}
