const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const n1 = v => Number.isInteger(v) ? String(v) : Number(v).toFixed(1);

const C = CAMPOS_CFG;
const P = PRESETS;

const MODOS_LED = ['Automático', 'Só Luz Dia', 'Só Luz Noite', 'Apagados'];
const GRUPOS = [
  ['🌡️ Temperatura e Subsolo', 'temp', ['tempLigar', 'tempDesligar', 'tempAlarmeBaixa', 'tempAlarmeAlta', 'usarSonda', 'tempSondaMax', 'quedaNoturna']],
  ['💧 Umidade', 'umid', ['usarBomba', 'umidLigar', 'umidParar', 'umidAlarmeBaixa', 'umidAlarmeAlta']],
  ['🌀 Cooler (Ventilação)', 'cool', ['usarCooler', 'tempCoolerLigar', 'coolerPorUmid']],
  ['☀️ Ciclo Dia/Noite e LEDs', 'ciclo', ['horaDia', 'horaNoite', 'fusoHorario', 'usarLedDia', 'usarLedNoite', 'modoLed']]
];
const ADV_IDS    = ['lampadaMaxMin', 'lampadaDescansoMin', 'bombaPulsoS', 'bombaIntervaloMin', 'bombaMaxHora', 'bombaMaxDiaS'];
const BOMBA_IDS  = ['umidLigar', 'umidParar', 'bombaPulsoS', 'bombaIntervaloMin', 'bombaMaxHora', 'bombaMaxDiaS'];
const COOLER_IDS = ['tempCoolerLigar', 'coolerPorUmid'];

const AL = [
  [1,    'Sensor Quente sem leitura — aquecimento desligado', 1],
  [2,    'Temperatura do ar ALTA', 1],
  [4,    'Temperatura do ar BAIXA', 1],
  [8,    'Reservatório de água baixo ou vazio', 0],
  [16,   'Umidade baixa', 0],
  [32,   'Umidade alta', 0],
  [64,   'A lâmpada atingiu o tempo máximo e o terrário ainda está frio', 0],
  [128,  'Configuração inválida — equipamentos desligados por segurança', 1],
  [256,  'Sensor Frio sem leitura — usando só o Sensor Quente', 0],
  [512,  'Sensor de Subsolo sem leitura', 0],
  [1024, 'Sensor de Subsolo muito quente — aquecimento desligado!', 1]
];

const ESP_OFFLINE_MS = 35000;
const OFFLINE_NOTIF_MS = 120000;
const NOTIF_PREF_KEY = 'terrario_notif_pref';
const NOTIF_CFG_KEY = 'terrario_notif_cfg';
const NOTIF_HIST_KEY = 'terrario_notif_hist';
const NOTIF_DEBOUNCE_MS = 20000;
const NOTIF_COOLDOWN_CRIT_MS = 30 * 60 * 1000;
const NOTIF_COOLDOWN_AVISO_MS = 2 * 60 * 60 * 1000;
const NOTIF_GLOBAL_MIN_MS = 5 * 60 * 1000;
const NOTIF_MAX_DIA = 8;

let auth = null, db = null;
let usuarioAtual = null;
let refEstado = null;
let refOffset = null;
let E = null;
let SEL = 0;
let CAT = 'Todos';
let modoCriar = false;
let formMontado = false;
let cmdPendenteTs = null;
let serverOffsetMs = 0;
let timerStatus = null;
let ultAlarmesNotif = 0;
let ultOfflineNotif = false;
let alarmeDesdeMs = {};
let notifEmEnvio = {};

function msg(t, ruim) {
  const m = $('msg');
  m.textContent = t;
  m.className = ruim ? 'e' : 'o';
}

function authMsg(t, ruim) {
  const m = $('auth-msg');
  m.textContent = t;
  m.className = ruim ? 'e' : 'o';
}

function fmtOut(c, v) {
  const n = +v;
  if (c.id === 'horaDia' || c.id === 'horaNoite') return String(Math.round(n)).padStart(2, '0') + ':00';
  if (c.id === 'fusoHorario') return (n >= 0 ? '+' : '') + Math.round(n) + ' h';
  return n.toFixed(c.passo < 1 ? 1 : 0) + (c.un ? ' ' + c.un : '');
}

function lerJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    const val = raw ? JSON.parse(raw) : fallback;
    return val && typeof val === 'object' ? val : fallback;
  } catch (_) { return fallback; }
}

function salvarJsonStorage(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
}

function lerCfgNotif() {
  const c = lerJsonStorage(NOTIF_CFG_KEY, {});
  const maxPausa = Date.now() + 24 * 60 * 60 * 1000;
  const pausa = Math.max(0, Math.min(Number(c.pausaAte || 0) || 0, maxPausa));
  return { modo: c.modo === 'todos' ? 'todos' : 'critico', pausaAte: pausa };
}

function salvarCfgNotif(cfg) {
  salvarJsonStorage(NOTIF_CFG_KEY, cfg);
}

function obterPrefNotif() {
  try { return localStorage.getItem(NOTIF_PREF_KEY); } catch (_) { return null; }
}

function salvarPrefNotif(v) {
  try { localStorage.setItem(NOTIF_PREF_KEY, v); } catch (_) {}
}

function suporteNotif() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function mostrarHintNotif(texto) {
  const h = $('notifHint');
  if (!h) return;
  if (!texto) { h.textContent = ''; h.classList.add('hidden'); return; }
  h.textContent = texto;
  h.classList.remove('hidden');
}

function atualizarUiNotif() {
  const card = $('cardNotifPrompt');
  const pill = $('btnNotifPill');
  const menu = $('notifMenu');
  if (!suporteNotif()) {
    card.classList.add('hidden');
    pill.classList.add('hidden');
    if (menu) menu.classList.add('hidden');
    return;
  }
  const perm = Notification.permission;
  const pref = obterPrefNotif();
  const cfg = lerCfgNotif();
  const pausado = cfg.pausaAte > Date.now();

  if (perm === 'granted') {
    card.classList.add('hidden');
    pill.classList.remove('hidden');
    pill.className = pausado ? 'notif-pill' : 'notif-pill on';
    pill.textContent = pausado ? '🔕 Alertas pausados' : (cfg.modo === 'todos' ? '🔔 Todos ativos' : '🔔 Só críticos');
    if (menu) {
      menu.querySelectorAll('[data-nmode]').forEach(b => {
        const m = b.dataset.nmode;
        b.classList.toggle('on', (m === 'pausa' && pausado) || (!pausado && m === cfg.modo));
      });
    }
  } else if (perm === 'denied') {
    card.classList.add('hidden');
    pill.classList.remove('hidden');
    pill.className = 'notif-pill';
    pill.textContent = '🔕 Alertas bloqueados';
    if (menu) menu.classList.add('hidden');
  } else {
    if (pref === 'nao') {
      card.classList.add('hidden');
      pill.classList.remove('hidden');
      pill.className = 'notif-pill';
      pill.textContent = '🔔 Ativar alertas';
    } else {
      card.classList.remove('hidden');
      pill.classList.add('hidden');
    }
    if (menu) menu.classList.add('hidden');
  }
}

async function fecharNotifTag(tag) {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.getNotifications) {
        const list = await reg.getNotifications({ tag });
        list.forEach(n => n.close());
      }
    }
  } catch (_) {}
}

async function dispararNotif(titulo, corpo, tag, forcar) {
  if (!suporteNotif() || Notification.permission !== 'granted') return false;
  if (!forcar) {
    const cfg = lerCfgNotif();
    if (cfg.pausaAte > Date.now()) return false;
    if (document.visibilityState === 'visible' && document.hasFocus()) return false;
  }
  const opts = {
    body: corpo,
    icon: './icon-192.png',
    badge: './badge-96.png',
    tag: tag || 'terrario-alerta',
    renotify: false,
    requireInteraction: false,
    silent: tag === 'terrario-aviso'
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(titulo, opts);
        return true;
      }
    }
  } catch (_) {}
  try { new Notification(titulo, opts); return true; } catch (_) { return false; }
}

async function ativarNotificacoes() {
  if (!suporteNotif()) return;
  try {
    const res = await Notification.requestPermission();
    salvarPrefNotif(res === 'granted' ? 'sim' : 'nao');
    atualizarUiNotif();
    if (res === 'granted') {
      const menu = $('notifMenu');
      if (menu) menu.classList.remove('hidden');
      mostrarHintNotif('Ativado no modo "Só críticos" para evitar excesso de avisos.');
    }
  } catch (_) {
    atualizarUiNotif();
  }
}

function podeEnviarPorHistorico(chave, isCritico) {
  const agora = Date.now();
  const hoje = new Date().toISOString().slice(0, 10);
  const raw = lerJsonStorage(NOTIF_HIST_KEY, {});
  const hist = {
    dia: raw.dia === hoje ? hoje : hoje,
    count: raw.dia === hoje ? Number(raw.count || 0) : 0,
    globalTs: Number(raw.globalTs || 0),
    porTag: raw.porTag && typeof raw.porTag === 'object' ? raw.porTag : {}
  };
  if (hist.count >= NOTIF_MAX_DIA && !isCritico) return false;
  const cd = isCritico ? NOTIF_COOLDOWN_CRIT_MS : NOTIF_COOLDOWN_AVISO_MS;
  if (agora - Number(hist.porTag[chave] || 0) < cd) return false;
  if (!isCritico && agora - hist.globalTs < NOTIF_GLOBAL_MIN_MS) return false;
  return true;
}

function registrarEnvioHistorico(chave) {
  const agora = Date.now();
  const hoje = new Date().toISOString().slice(0, 10);
  const raw = lerJsonStorage(NOTIF_HIST_KEY, {});
  const hist = {
    dia: hoje,
    count: raw.dia === hoje ? Number(raw.count || 0) : 0,
    globalTs: agora,
    porTag: raw.porTag && typeof raw.porTag === 'object' ? Object.assign({}, raw.porTag) : {}
  };
  hist.count += 1;
  hist.porTag[chave] = agora;
  salvarJsonStorage(NOTIF_HIST_KEY, hist);
}

function verificarAlertasNotif(novoAlarmes) {
  const agora = Date.now();
  const cfg = lerCfgNotif();
  const criticos = [];
  const avisos = [];

  AL.forEach(a => {
    const bit = a[0];
    const ativo = !!(novoAlarmes & bit);
    const crit = !!a[2] || bit === 8;
    if (!ativo) {
      delete alarmeDesdeMs[bit];
      return;
    }
    if (!alarmeDesdeMs[bit]) alarmeDesdeMs[bit] = agora;
    if (agora - alarmeDesdeMs[bit] < NOTIF_DEBOUNCE_MS) return;
    if (!crit && cfg.modo !== 'todos') return;
    const chave = 'al_' + bit;
    if (notifEmEnvio[chave] || !podeEnviarPorHistorico(chave, crit)) return;
    (crit ? criticos : avisos).push(a);
  });

  if (criticos.length) {
    const tag = criticos.some(a => a[0] === 8) && criticos.length === 1 ? 'terrario-agua' : 'terrario-critico';
    const chaves = criticos.map(a => 'al_' + a[0]);
    chaves.forEach(k => { notifEmEnvio[k] = true; });
    dispararNotif('⚠️ Alerta no Terrário', criticos.map(a => a[1]).join(' · '), tag, false).then(ok => {
      chaves.forEach(k => { delete notifEmEnvio[k]; });
      if (ok) chaves.forEach(k => registrarEnvioHistorico(k));
    });
  } else if (avisos.length) {
    const chaves = avisos.map(a => 'al_' + a[0]);
    chaves.forEach(k => { notifEmEnvio[k] = true; });
    dispararNotif('ℹ️ Aviso do Terrário', avisos.map(a => a[1]).join(' · '), 'terrario-aviso', false).then(ok => {
      chaves.forEach(k => { delete notifEmEnvio[k]; });
      if (ok) chaves.forEach(k => registrarEnvioHistorico(k));
    });
  }

  if (!(novoAlarmes & (1 | 2 | 4 | 128 | 1024))) fecharNotifTag('terrario-critico');
  if (!(novoAlarmes & 8)) fecharNotifTag('terrario-agua');
  ultAlarmesNotif = novoAlarmes;
}

function medidor(v, zonas, min, max) {
  const pct = x => Math.max(0, Math.min(100, (x - min) / (max - min) * 100));
  let ini = 0;
  const g = zonas.map(z => {
    const f = pct(z[0]);
    const s = 'var(--' + z[1] + ') ' + ini + '% ' + f + '%';
    ini = f;
    return s;
  });
  return { fundo: 'linear-gradient(to right,' + g.join(',') + ')', pos: v == null ? 50 : pct(v) };
}

function estT(t, alB, lig, des, alA) {
  if (t == null) return ['Sem leitura', 'bad'];
  if (t < alB)   return ['Frio demais', 'bad'];
  if (t < lig)   return ['Abaixo do ideal', 'warn'];
  if (t <= des)  return ['No ponto ideal', 'ok'];
  if (t < alA)   return ['Acima do ideal', 'warn'];
  return ['Quente demais', 'bad'];
}

function estU(u, c) {
  if (u == null)               return ['Sem leitura', 'bad'];
  if (u < c.umidAlarmeBaixa)   return ['Muito seco', 'bad'];
  if (u < c.umidLigar)         return ['Abaixo do alvo', 'warn'];
  if (u <= c.umidParar)        return ['No ponto ideal', 'ok'];
  if (u < c.umidAlarmeAlta)    return ['Acima do alvo', 'ok'];
  return ['Úmido demais', 'bad'];
}

function gauge(pre, v, est, m, meta) {
  $(pre + 'v').textContent = v == null ? '--' : Number(v).toFixed(1);
  $(pre + 'e').textContent = est[0];
  $(pre + 'e').className = 'est ' + est[1];
  $(pre + 'm').style.background = m.fundo;
  $(pre + 'd').style.left = m.pos + '%';
  const s = $(pre + 't').children;
  s[0].textContent = meta[0];
  s[1].textContent = meta[1];
  s[2].textContent = meta[2];
}

function normalizarCfg(rawCfg, presetObj) {
  const base = Object.assign({}, presetObj.padrao);
  if (rawCfg && typeof rawCfg === 'object') {
    C.forEach(c => {
      if (rawCfg[c.id] !== undefined && rawCfg[c.id] !== null && isFinite(+rawCfg[c.id])) {
        base[c.id] = +rawCfg[c.id];
      }
    });
  }
  return base;
}

function atualizarStatusConexao() {
  const dot = $('dotLive');
  const st = $('statusEsp');
  if (!E || !E.ts) {
    dot.className = 'dot-live off';
    st.textContent = 'Aguardando primeira conexão do terrário…';
    return;
  }
  const agoraSrv = Date.now() + serverOffsetMs;
  const difMs = Math.max(0, agoraSrv - Number(E.ts));
  const seg = Math.round(difMs / 1000);
  if (difMs <= ESP_OFFLINE_MS) {
    dot.className = 'dot-live';
    st.textContent = seg <= 3 ? 'Terrário online · agora' : ('Terrário online · há ' + seg + ' s');
    if (ultOfflineNotif) { ultOfflineNotif = false; fecharNotifTag('terrario-offline'); }
  } else {
    dot.className = 'dot-live dead';
    const min = Math.floor(seg / 60);
    st.textContent = min >= 1
      ? ('Terrário offline · última leitura há ' + min + ' min')
      : ('Terrário sem resposta há ' + seg + ' s');
    if (!ultOfflineNotif && !notifEmEnvio.offline && difMs > ESP_OFFLINE_MS + OFFLINE_NOTIF_MS && podeEnviarPorHistorico('offline', false)) {
      notifEmEnvio.offline = true;
      dispararNotif('📡 Terrário sem sinal', 'O aparelho está há mais de 2 min sem enviar dados.', 'terrario-offline', false).then(ok => {
        delete notifEmEnvio.offline;
        if (ok) {
          ultOfflineNotif = true;
          registrarEnvioHistorico('offline');
        }
      });
    }
  }
}

function desenha() {
  if (!E) return;
  const p = P.find(x => x.id === E.preset) || P[0];
  const c = normalizarCfg(E.cfg, p);
  const t = E.temp != null ? Number(E.temp) : null;
  const u = E.umid != null ? Number(E.umid) : null;

  $('sub').textContent = (p.emoji || '') + ' ' + (p.nome || '') + ' · Nuvem';
  atualizarStatusConexao();

  const cp = $('cicloPill');
  if (E.ntpOk) {
    cp.className = 'ciclo-pill ' + (E.ehNoite ? 'noite' : 'dia');
    cp.textContent = (E.ehNoite ? '🌙 Noite' : '☀️ Dia') + ' · ' + (E.horaStr || '--:--') +
      (E.ehNoite && c.quedaNoturna > 0 ? ' (−' + n1(c.quedaNoturna) + '°C)' : '');
  } else {
    cp.className = 'ciclo-pill';
    cp.textContent = '🕒 Buscando hora…';
  }

  const queda = (E.ntpOk && E.ehNoite) ? (c.quedaNoturna || 0) : 0;
  const tLig  = E.tempAlvoLigar != null ? Number(E.tempAlvoLigar) : Math.max(10, c.tempLigar - queda);
  const tDes  = E.tempAlvoDesligar != null ? Number(E.tempAlvoDesligar) : Math.max(12, c.tempDesligar - queda);
  const tAlB  = Math.max(6, c.tempAlarmeBaixa - queda);

  const dht1Ok = E.dht1Ok !== undefined ? !!E.dht1Ok : (t != null);
  const dht2Ok = !!E.dht2Ok;
  const sondaOk = !!E.sondaOk;

  $('trot').textContent = '🌡️ Temp. Quente' + (E.ntpOk && E.ehNoite ? ' (Noite)' : '');
  $('urot').textContent = (dht1Ok && dht2Ok) ? '💧 Umidade média' : (dht1Ok ? '💧 Umidade (Sensor Quente)' : (dht2Ok ? '💧 Umidade (Sensor Frio)' : '💧 Umidade'));

  gauge('t', t, estT(t, tAlB, tLig, tDes, c.tempAlarmeAlta),
    medidor(t, [[tAlB, 'bad'], [tLig, 'warn'], [tDes, 'ok'], [c.tempAlarmeAlta, 'warn'], [c.tempAlarmeAlta + 3, 'bad']], tAlB - 3, c.tempAlarmeAlta + 3),
    [n1(tAlB) + '°', (E.ntpOk && E.ehNoite ? 'noite ' : 'ideal ') + n1(tLig) + '–' + n1(tDes) + '°', n1(c.tempAlarmeAlta) + '°']);

  const umin = Math.max(0, c.umidAlarmeBaixa - 10);
  const umax = Math.min(100, c.umidAlarmeAlta + 8);
  gauge('u', u, estU(u, c),
    medidor(u, [[c.umidAlarmeBaixa, 'bad'], [c.umidLigar, 'warn'], [c.umidParar, 'ok'], [c.umidAlarmeAlta, 'leaf'], [umax, 'bad']], umin, umax),
    [c.umidAlarmeBaixa + '%', 'alvo ' + c.umidLigar + '–' + c.umidParar + '%', c.umidAlarmeAlta + '%']);

  const tQ = E.tempQuente != null ? Number(E.tempQuente) : t;
  const uQ = E.umidQuente != null ? Number(E.umidQuente) : u;
  const tF = E.tempFria != null ? Number(E.tempFria) : null;
  const uF = E.umidFria != null ? Number(E.umidFria) : null;
  const tS = E.tempSonda != null ? Number(E.tempSonda) : null;
  const grad = E.gradiente != null ? Number(E.gradiente) : (dht1Ok && dht2Ok && tQ != null && tF != null ? (tQ - tF) : null);
  const sHot = sondaOk && tS != null && tS >= c.tempSondaMax;
  const gTxt = grad != null ? ('Dif. ' + (grad >= 0 ? '+' : '') + grad.toFixed(1) + ' °C') : 'sem diferença';

  $('sensores').innerHTML =
    '<div class="scard' + (dht1Ok ? '' : ' bad') + '">' +
      '<div class="st">🔥 Sensor Quente</div>' +
      '<div class="sv">' + (dht1Ok && tQ != null ? (tQ.toFixed(1) + ' °C') : 'Falha') + '</div>' +
      '<div class="ss">' + (dht1Ok && uQ != null ? ('Umid ' + uQ.toFixed(0) + '%') : 'Sensor principal') + '</div>' +
    '</div>' +
    '<div class="scard' + (dht2Ok ? '' : ' warn') + '">' +
      '<div class="st">❄️ Sensor Frio</div>' +
      '<div class="sv">' + (dht2Ok && tF != null ? (tF.toFixed(1) + ' °C') : 'Falha') + '</div>' +
      '<div class="ss">' + (dht2Ok && uF != null ? ('Umid ' + uF.toFixed(0) + '% · ' + gTxt) : 'Usando só o Quente') + '</div>' +
    '</div>' +
    '<div class="scard' + (sHot ? ' bad' : ((!sondaOk && c.usarSonda) ? ' warn' : '')) + '">' +
      '<div class="st">🌡️ Sensor de Subsolo</div>' +
      '<div class="sv">' + (sondaOk && tS != null ? (tS.toFixed(1) + ' °C') : (c.usarSonda ? 'Falha' : 'Desativado')) + '</div>' +
      '<div class="ss">' + (sHot ? 'SUPERAQUECIDO!' : ('limite ' + n1(c.tempSondaMax) + ' °C')) + '</div>' +
    '</div>';

  const nOk = E.nivelOk !== undefined ? !!E.nivelOk : null;
  const nPct = (nOk && E.nivelAgua != null) ? Math.max(0, Math.min(100, Math.round(Number(E.nivelAgua)))) : null;
  const tankCard = $('tankCard');
  const tankWater = $('tankWater');
  let tCls = 'off', tAlt = 0, tEst = 'Aguardando leitura…', tEstCls = 'warn', tSub = 'Mínimo seguro: 10%';

  if (!c.usarBomba && nPct === null) {
    tEst = 'Bomba não usada neste animal'; tEstCls = 'ok'; tSub = 'Medição opcional';
  } else if (nPct !== null) {
    tAlt = nPct;
    const baixo = E.reservatorio === false || nPct <= 10;
    if (baixo) {
      tCls = 'bad'; tEst = 'Vazio ou muito baixo — bomba bloqueada'; tEstCls = 'bad';
    } else if (nPct <= 30) {
      tCls = 'warn'; tEst = 'Quase vazio — complete em breve'; tEstCls = 'warn';
    } else if (nPct <= 70) {
      tCls = 'ok'; tEst = 'Bom nível de água'; tEstCls = 'ok';
    } else {
      tCls = 'ok'; tEst = 'Reservatório cheio'; tEstCls = 'ok';
    }
    const distTxt = E.nivelDistCm != null ? ('Distância: ' + Number(E.nivelDistCm).toFixed(1).replace('.', ',') + ' cm · ') : '';
    tSub = distTxt + (E.bomba ? 'Borrifando agora' : 'Mínimo seguro: 10%');
  } else if (nOk === false) {
tCls = 'bad'; tEst = 'Sensor de nível sem leitura'; tEstCls = 'bad'; tSub = 'Verifique o sensor de nível — bomba bloqueada';
  } else if (E.reservatorio !== false) {
    tCls = 'ok'; tAlt = 75; tEst = 'Nível ok'; tEstCls = 'ok';
  }

  tankCard.className = 'tank-card ' + tCls + (E.bomba ? ' pump' : '');
  tankWater.style.height = tAlt + '%';
  tankWater.classList.toggle('empty', tAlt <= 1);
  $('tankPill').textContent = nPct !== null ? (nPct + '%') : (nOk === false ? '?' : (E.reservatorio === false ? '0%' : 'OK'));
  $('tankPct').textContent = nPct !== null ? String(nPct) : '--';
  $('tankUnit').textContent = nPct !== null ? '%' : '';
  $('tankEst').textContent = tEst;
  $('tankEst').className = 'est ' + tEstCls;
  $('tankSub').textContent = tSub;

  $('chips').innerHTML =
    '<span class="chip' + (E.lampada ? ' on' : '') + '">' + (E.lampada ? '🔆' : '💡') + ' Lâmpada ' + (E.lampada ? 'ligada' : 'desligada') + '</span>' +
    '<span class="chip' + (E.bomba ? ' wet' : '') + '">💧 Bomba ' + (E.bomba ? 'ligada' : (c.usarBomba ? 'desligada' : 'não usada')) + '</span>' +
    '<span class="chip' + (E.cooler ? ' cool' : '') + '">🌀 Cooler ' + (E.cooler ? 'ligado' : (c.usarCooler ? 'desligado' : 'desativado')) + '</span>' +
    '<span class="chip' + (E.ledDia ? ' day' : '') + '">☀️ LED Dia ' + (E.ledDia ? 'ligado' : (c.usarLedDia ? 'desligado' : 'desativado')) + '</span>' +
    '<span class="chip' + (E.ledNoite ? ' night' : '') + '">🌙 LED Noite ' + (E.ledNoite ? 'ligado' : (c.usarLedNoite ? 'desligado' : 'desativado')) + '</span>';

  const alm = Number(E.alarmes || 0);
  let h = '';
  AL.forEach(a => {
    if (alm & a[0]) {
      h += '<div class="al ' + (a[2] ? 'c' : 'a') + '"><span>' + (a[2] ? '⚠️' : 'ℹ️') + '</span><span>' + esc(a[1]) + '</span></div>';
    }
  });
  $('als').innerHTML = h;
  verificarAlertasNotif(alm);

  $('rodape').textContent = 'Bomba hoje: ' + (E.bombaHojeS || 0) + ' s · borrifadas/h: ' + (E.pulsosHora || 0) +
    ' · LEDs: ' + (MODOS_LED[Math.round(c.modoLed || 0)] || 'Automático');
}

function campoHtml(c, p, v) {
  const k = 'f_' + c.id;
  if (c.tipo === 3 || c.tipo === 5) {
    const bloq = (c.tipo === 3 && !p.bomba);
    return '<label class="sw" id="w_' + c.id + '"><span>' + esc(c.rot) +
      (bloq ? '<br><small class="mut">Bloqueada para este animal</small>' : '') +
      '</span><input type="checkbox" id="' + k + '" ' + (v[c.id] ? 'checked' : '') + ' ' + (bloq ? 'disabled' : '') + '><span class="tg"></span></label>';
  }
  if (c.tipo === 6) {
    const val = Math.round(v[c.id] || 0);
    return '<div class="campo" id="w_' + c.id + '"><div class="l"><span>' + esc(c.rot) + '</span><output id="o_' + c.id + '">' + esc(MODOS_LED[val] || MODOS_LED[0]) + '</output></div>' +
      '<input type="hidden" id="' + k + '" value="' + val + '">' +
      '<div class="seg" id="seg_' + c.id + '">' +
      MODOS_LED.map((m, idx) => '<button type="button" class="seg-b' + (idx === val ? ' on' : '') + '" data-v="' + idx + '">' + esc(m) + '</button>').join('') +
      '</div></div>';
  }
  const lo = p.min[c.id], hi = p.max[c.id];
  return '<div class="campo" id="w_' + c.id + '"><div class="l"><span>' + esc(c.rot) + '</span><output id="o_' + c.id + '"></output></div>' +
    '<input type="range" id="' + k + '" min="' + lo + '" max="' + hi + '" step="' + c.passo + '" value="' + v[c.id] + '" ' + (lo === hi ? 'disabled' : '') + '>' +
    '<div class="fx"><span>' + esc(fmtOut(c, lo)) + '</span><span>faixa permitida' + (lo === hi ? ' (fixo)' : '') + '</span><span>' + esc(fmtOut(c, hi)) + '</span></div></div>';
}

function rot(c) {
  if (c.tipo === 3 || c.tipo === 5) return;
  if (c.tipo === 6) {
    const val = Math.round(+$('f_' + c.id).value || 0);
    $('o_' + c.id).textContent = MODOS_LED[val] || MODOS_LED[0];
    document.querySelectorAll('#seg_' + c.id + ' .seg-b').forEach(b => b.classList.toggle('on', +b.dataset.v === val));
    return;
  }
  const e = $('f_' + c.id), lo = +e.min, hi = +e.max;
  $('o_' + c.id).textContent = fmtOut(c, e.value);
  e.style.setProperty('--p', (hi > lo ? (e.value - lo) / (hi - lo) * 100 : 100) + '%');
}

function lerForm() {
  const v = {};
  C.forEach(c => {
    const e = $('f_' + c.id);
    v[c.id] = (c.tipo === 3 || c.tipo === 5) ? (e.checked ? 1 : 0) : parseFloat(e.value);
  });
  return v;
}

function checa(v) {
  const r = [
    [v.tempAlarmeBaixa + 1 > v.tempLigar,      'O alarme de frio precisa ficar pelo menos 1 °C abaixo do ponto que liga a lâmpada.'],
    [v.tempLigar + 1 > v.tempDesligar,         'A lâmpada precisa ligar pelo menos 1 °C abaixo do ponto em que desliga.'],
    [v.tempDesligar - v.tempLigar > 6,         'Diferença entre ligar e desligar a lâmpada grande demais (máximo 6 °C).'],
    [v.tempDesligar + 1 > v.tempAlarmeAlta,    'O alarme de calor precisa ficar pelo menos 1 °C acima do ponto que desliga a lâmpada.'],
    [v.tempSondaMax < v.tempDesligar + 1,      'O limite máximo do Sensor de Subsolo precisa ficar pelo menos 1 °C acima do ponto que desliga a lâmpada.'],
    [v.tempCoolerLigar < v.tempDesligar + 0.5, 'O cooler precisa ligar pelo menos 0,5 °C acima do ponto em que a lâmpada desliga.'],
    [v.umidAlarmeBaixa + 3 > v.umidLigar,      'O alarme de ar seco precisa ficar pelo menos 3 % abaixo do ponto que liga a bomba.'],
    [v.umidLigar + 3 > v.umidParar,            'A bomba precisa ligar pelo menos 3 % abaixo do ponto em que para.'],
    [v.umidParar + 3 > v.umidAlarmeAlta,       'O alarme de umidade alta precisa ficar pelo menos 3 % acima do ponto que para a bomba.'],
    [Math.abs(v.horaDia - v.horaNoite) < 1,    'O horário de início do Dia e o horário da Noite não podem ser iguais.']
  ];
  const x = r.find(a => a[0]);
  return x ? x[1] : '';
}

function atualizaForm() {
  C.forEach(rot);
  const onBomba = $('f_usarBomba').checked;
  BOMBA_IDS.forEach(id => { const w = $('w_' + id); if (w) w.classList.toggle('hidden', !onBomba); });
  const onCooler = $('f_usarCooler').checked;
  COOLER_IDS.forEach(id => { const w = $('w_' + id); if (w) w.classList.toggle('hidden', !onCooler); });
  const onSonda = $('f_usarSonda').checked;
  const ws = $('w_tempSondaMax'); if (ws) ws.classList.toggle('hidden', !onSonda);

  const fb = $('fichaBomba');
  if (fb && P[SEL].id === 'custom') fb.textContent = onBomba ? 'Permitida' : 'Bloqueada';

  const er = checa(lerForm());
  $('aplicar').disabled = !!er;
  if (er) msg(er, 1);
  else if ($('msg').className === 'e') msg('', 0);
}

function monta(p, v) {
  const d = p.padrao;
  const isCustom = (p.id === 'custom');
  $('pem').textContent = p.emoji;
  $('pnome').textContent = p.nome;
  $('psub').textContent = p.sub;
  $('ficha').innerHTML =
    '<div><small>Ar ideal</small><b>' + n1(d.tempLigar) + '–' + n1(d.tempDesligar) + ' °C</b></div>' +
    '<div><small>Umidade</small><b>' + d.umidLigar + '–' + d.umidParar + ' %</b></div>' +
    '<div><small>Subsolo máx.</small><b>' + n1(d.tempSondaMax) + ' °C</b></div>' +
    '<div><small>Bomba</small><b id="fichaBomba">' + (isCustom ? (v.usarBomba ? 'Permitida' : 'Bloqueada') : (p.bomba ? 'Permitida' : 'Bloqueada')) + '</b></div>';
  $('aviso').textContent = p.aviso;
  $('note').className = 'note' + (isCustom ? ' warn' : '');
  $('fontes').textContent = p.fontes && p.fontes !== '—' ? 'Fontes: ' + p.fontes : '';

  const byId = id => C.find(x => x.id === id);
  let h = '';
  GRUPOS.forEach(g => {
    h += '<div class="grp ' + g[1] + '"><h3>' + esc(g[0]) + '</h3>';
    g[2].forEach(id => { const c = byId(id); if (c) h += campoHtml(c, p, v); });
    h += '</div>';
  });
  h += '<details class="adv"><summary>⚙️ Avançado: tempos da lâmpada e bomba</summary><div class="grp umid">';
  ADV_IDS.forEach(id => { const c = byId(id); if (c) h += campoHtml(c, p, v); });
  h += '</div></details>';

  $('campos').innerHTML = h;
  C.forEach(c => {
    if (c.tipo === 6) {
      $('seg_' + c.id).onclick = e => {
        const b = e.target.closest('.seg-b');
        if (!b) return;
        $('f_' + c.id).value = b.dataset.v;
        atualizaForm();
      };
    } else {
      $('f_' + c.id).oninput = atualizaForm;
    }
  });
  formMontado = true;
  atualizaForm();
}

function carregaPadrao(i, aviso) {
  SEL = i;
  monta(P[i], P[i].padrao);
  msg(aviso || ('Valores padrão de ' + P[i].nome + ' carregados. Ainda NÃO foram aplicados.'), 0);
}

async function aplicar() {
  if (!usuarioAtual) return;
  const p = P[SEL];
  const v = lerForm();
  const foraFaixa = C.find(c => !Number.isFinite(v[c.id]) || v[c.id] < p.min[c.id] - 1e-4 || v[c.id] > p.max[c.id] + 1e-4);
  if (foraFaixa) { msg('Valor fora da faixa permitida em: ' + foraFaixa.rot, 1); return; }
  const er = checa(v);
  if (er) { msg(er, 1); return; }

  const atualCfg = E ? normalizarCfg(E.cfg, P.find(x => x.id === E.preset) || p) : null;
  const dif = atualCfg
    ? C.filter(c => atualCfg[c.id] !== v[c.id]).map(c => '• ' + c.rot + ': ' + atualCfg[c.id] + ' → ' + v[c.id] + (c.un ? ' ' + c.un : ''))
    : [];

  let t = 'Enviar configuração ao terrário?\n\nAnimal: ' + p.nome +
    (E && p.id !== E.preset ? '  (TROCA DE ANIMAL)' : '') + '\n' +
    (dif.length ? dif.join('\n') : '(valores iguais aos atuais)');
  if (p.id === 'custom') t += '\n\nATENÇÃO: modo personalizado, sem as faixas da espécie.';
  if (!confirm(t)) return;

  const ts = Math.max(1, Math.round(Date.now() + serverOffsetMs));
  cmdPendenteTs = ts;
  $('aplicar').disabled = true;
  msg('Enviando alterações… aguardando confirmação do terrário…', 0);

  try {
    await db.ref('usuarios/' + usuarioAtual.uid + '/comando').set({
      preset: p.id,
      ts: ts,
      cfg: v
    });
  } catch (err) {
    cmdPendenteTs = null;
    msg('Erro ao enviar comando: ' + (err.message || err), 1);
    atualizaForm();
  }
}

function lista() {
  const q = norm($('busca').value);
  const cats = ['Todos'].concat(P.map(p => p.cat).filter((c, i, a) => a.indexOf(c) === i));
  $('cats').innerHTML = cats.map(c => '<button type="button" class="cat' + (c === CAT ? ' on' : '') + '" data-c="' + esc(c) + '">' + esc(c) + '</button>').join('');
  let h = '', ult = '';
  P.forEach((p, i) => {
    if (CAT !== 'Todos' && p.cat !== CAT) return;
    if (q && !norm(p.nome + ' ' + p.sub + ' ' + p.cat).includes(q)) return;
    if (p.cat !== ult) { ult = p.cat; h += '<div class="catt">' + esc(p.cat) + '</div>'; }
    const d = p.padrao;
    h += '<button type="button" class="it' + (i === SEL ? ' sel' : '') + '" data-i="' + i + '">' +
      '<span class="em">' + esc(p.emoji) + '</span>' +
      '<span class="tx"><b>' + esc(p.nome) + '</b><small>' + esc(p.sub) + '</small></span>' +
      '<span class="rg">' + n1(d.tempLigar) + '–' + n1(d.tempDesligar) + ' °C<br>' + d.umidLigar + '–' + d.umidParar + ' %' +
      (E && p.id === E.preset ? '<br><b>em uso</b>' : '') + '</span></button>';
  });
  $('lista').innerHTML = h || '<p class="mut" style="padding:14px">Nenhum animal encontrado.</p>';
}

function abre() {
  lista();
  $('sheet').classList.add('open');
  $('sheet').setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function fecha() {
  $('sheet').classList.remove('open');
  $('sheet').setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

function traduzirErroAuth(code) {
  const mapa = {
    'auth/invalid-email': 'E-mail inválido.',
    'auth/user-not-found': 'E-mail ou senha incorretos.',
    'auth/wrong-password': 'E-mail ou senha incorretos.',
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
    'auth/invalid-login-credentials': 'E-mail ou senha incorretos.',
    'auth/user-disabled': 'Esta conta está desativada.',
    'auth/operation-not-allowed': 'Método de acesso não habilitado.',
    'auth/email-already-in-use': 'Este e-mail já possui uma conta cadastrada.',
    'auth/weak-password': 'A senha precisa ter pelo menos 6 caracteres.',
    'auth/too-many-requests': 'Muitas tentativas. Aguarde alguns instantes.',
    'auth/network-request-failed': 'Sem conexão com a internet.'
  };
  return mapa[code] || ('Erro de autenticação: ' + code);
}

function iniciarEscutaUsuario(user) {
  usuarioAtual = user;
  $('telaAuth').classList.add('hidden');
  $('telaPainel').classList.remove('hidden');
  $('btnSair').classList.remove('hidden');
  $('userBadge').textContent = user.email;
  $('emailVincular').textContent = user.email;
  atualizarUiNotif();

  if (!formMontado) monta(P[0], P[0].padrao);

  refOffset = db.ref('.info/serverTimeOffset');
  refOffset.on('value', snap => {
    serverOffsetMs = snap.val() || 0;
  });

  refEstado = db.ref('usuarios/' + user.uid + '/estado');
  refEstado.on('value', snap => {
    const val = snap.val();
    if (!val) {
      E = null;
      atualizarStatusConexao();
      return;
    }
    const eraVazio = !E;
    E = val;
    desenha();

    const idx = Math.max(0, P.findIndex(x => x.id === E.preset));
    if (eraVazio) {
      SEL = idx;
      monta(P[SEL], normalizarCfg(E.cfg, P[SEL]));
    }

    if (cmdPendenteTs && E.cmdTs && Number(E.cmdTs) === cmdPendenteTs) {
      cmdPendenteTs = null;
      if (E.cmdErro) {
        msg('Recusado pelo terrário: ' + E.cmdErro, 1);
      } else {
        SEL = idx;
        monta(P[SEL], normalizarCfg(E.cfg, P[SEL]));
        msg('Configuração salva e aplicada no terrário!', 0);
      }
      atualizaForm();
    }
  });

  clearInterval(timerStatus);
  timerStatus = setInterval(atualizarStatusConexao, 5000);
}

function encerrarSessaoUi() {
  if (refEstado) { refEstado.off(); refEstado = null; }
  if (refOffset) { refOffset.off(); refOffset = null; }
  clearInterval(timerStatus);
  usuarioAtual = null;
  E = null;
  SEL = 0;
  formMontado = false;
  cmdPendenteTs = null;
  ultAlarmesNotif = 0;
  ultOfflineNotif = false;
  alarmeDesdeMs = {};
  notifEmEnvio = {};
  $('telaPainel').classList.add('hidden');
  $('btnSair').classList.add('hidden');
  $('telaAuth').classList.remove('hidden');
  $('authSenha').value = '';
  $('authConfirma').value = '';
  $('userBadge').textContent = '';
  $('emailVincular').textContent = '';
  $('sub').textContent = 'Acesso remoto seguro';
}

function initApp() {

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  firebase.initializeApp(FIREBASE_CONFIG);
  auth = firebase.auth();
  db = firebase.database();

  $('tabLogin').onclick = () => {
    modoCriar = false;
    $('tabLogin').classList.add('on');
    $('tabCriar').classList.remove('on');
    $('wrapConfirma').classList.add('hidden');
    $('authConfirma').required = false;
    $('btnAuth').textContent = 'Entrar no painel';
    $('btnReset').classList.remove('hidden');
    authMsg('', 0);
  };
  $('tabCriar').onclick = () => {
    modoCriar = true;
    $('tabCriar').classList.add('on');
    $('tabLogin').classList.remove('on');
    $('wrapConfirma').classList.remove('hidden');
    $('authConfirma').required = true;
    $('btnAuth').textContent = 'Criar conta e entrar';
    $('btnReset').classList.add('hidden');
    authMsg('', 0);
  };

  $('verSenha').onchange = () => {
    const t = $('verSenha').checked ? 'text' : 'password';
    $('authSenha').type = t;
    $('authConfirma').type = t;
  };

  $('formAuth').onsubmit = async e => {
    e.preventDefault();
    const email = $('authEmail').value.trim();
    const senha = $('authSenha').value;
    if (modoCriar && senha !== $('authConfirma').value) {
      authMsg('As senhas digitadas não conferem.', 1);
      return;
    }
    $('btnAuth').disabled = true;
    authMsg(modoCriar ? 'Criando conta…' : 'Entrando…', 0);
    try {
      if (modoCriar) await auth.createUserWithEmailAndPassword(email, senha);
      else await auth.signInWithEmailAndPassword(email, senha);
      authMsg('', 0);
    } catch (err) {
      authMsg(traduzirErroAuth(err.code), 1);
    } finally {
      $('btnAuth').disabled = false;
    }
  };

  $('btnReset').onclick = async () => {
    const email = $('authEmail').value.trim();
    if (!email) { authMsg('Digite seu e-mail acima para recuperar a senha.', 1); return; }
    try {
      await auth.sendPasswordResetEmail(email);
      authMsg('Se existir uma conta com esse e-mail, enviaremos um link de redefinição.', 0);
    } catch (err) {
      if (err && (err.code === 'auth/user-not-found' || err.code === 'auth/invalid-email')) {
        authMsg('Se existir uma conta com esse e-mail, enviaremos um link de redefinição.', 0);
      } else {
        authMsg(traduzirErroAuth(err.code), 1);
      }
    }
  };

  $('btnSair').onclick = () => auth.signOut();

  $('btnNotifSim').onclick = ativarNotificacoes;
  $('btnNotifNao').onclick = () => { salvarPrefNotif('nao'); atualizarUiNotif(); };
  $('btnNotifPill').onclick = () => {
    if (Notification.permission === 'granted') {
      const m = $('notifMenu');
      m.classList.toggle('hidden');
      mostrarHintNotif('');
      atualizarUiNotif();
    } else if (Notification.permission === 'denied') {
      alert('As notificações estão bloqueadas: libere em Configurações do site → Notificações.');
    } else {
      ativarNotificacoes();
    }
  };
  $('notifMenu').onclick = e => {
    const b = e.target.closest('[data-nmode]');
    if (!b) return;
    const mode = b.dataset.nmode;
    const cfg = lerCfgNotif();
    if (mode === 'pausa') {
      cfg.pausaAte = Date.now() + 2 * 60 * 60 * 1000;
      mostrarHintNotif('Alertas pausados por 2 horas.');
    } else {
      cfg.modo = mode;
      cfg.pausaAte = 0;
      mostrarHintNotif(mode === 'todos' ? 'Modo alterado: todos os avisos.' : 'Modo alterado: só críticos.');
    }
    salvarCfgNotif(cfg);
    atualizarUiNotif();
  };
  $('btnNotifTeste').onclick = () => {
    dispararNotif('🌿 Teste de alerta', 'Notificação configurada sem repetição excessiva.', 'terrario-teste', true).then(ok => {
      mostrarHintNotif(ok ? 'Notificação de teste enviada!' : 'Não foi possível enviar o teste.');
    });
  };
  $('btnNotifFechar').onclick = () => $('notifMenu').classList.add('hidden');

  $('pick').onclick = abre;
  $('sheet').onclick = e => { if (e.target === $('sheet')) fecha(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') fecha(); });
  $('busca').oninput = lista;
  $('cats').onclick = e => { const b = e.target.closest('.cat'); if (b) { CAT = b.dataset.c; lista(); } };
  $('lista').onclick = e => { const b = e.target.closest('.it'); if (b) { fecha(); carregaPadrao(+b.dataset.i); } };
  $('padrao').onclick = () => carregaPadrao(SEL, 'Valores padrão carregados. Ainda NÃO foram aplicados.');
  $('aplicar').onclick = aplicar;

  auth.onAuthStateChanged(user => {
    if (user) iniciarEscutaUsuario(user);
    else encerrarSessaoUi();
  });
}

initApp();
