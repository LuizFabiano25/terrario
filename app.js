// app.js - Lógica completa do PWA Terrário v3 (Firebase Auth + Realtime DB)

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const n1 = v => Number.isInteger(v) ? String(v) : Number(v).toFixed(1);

const C = CAMPOS_CFG;
const P = PRESETS;

const MODOS_LED = ['Auto NTP', 'Forçar Dia', 'Forçar Noite', 'Desligar'];
const GRUPOS = [
  ['🌡️ Temperatura e Sonda', 'temp', ['tempLigar', 'tempDesligar', 'tempAlarmeBaixa', 'tempAlarmeAlta', 'usarSonda', 'tempSondaMax', 'quedaNoturna']],
  ['💧 Umidade', 'umid', ['usarBomba', 'umidLigar', 'umidParar', 'umidAlarmeBaixa', 'umidAlarmeAlta']],
  ['🌀 Cooler Exaustor', 'cool', ['usarCooler', 'tempCoolerLigar', 'coolerPorUmid']],
  ['☀️ Ciclo Dia/Noite e LEDs', 'ciclo', ['horaDia', 'horaNoite', 'fusoHorario', 'usarLedDia', 'usarLedNoite', 'modoLed']]
];
const ADV_IDS    = ['lampadaMaxMin', 'lampadaDescansoMin', 'bombaPulsoS', 'bombaIntervaloMin', 'bombaMaxHora', 'bombaMaxDiaS'];
const BOMBA_IDS  = ['umidLigar', 'umidParar', 'bombaPulsoS', 'bombaIntervaloMin', 'bombaMaxHora', 'bombaMaxDiaS'];
const COOLER_IDS = ['tempCoolerLigar', 'coolerPorUmid'];

const AL = [
  [1,    'Sensor DHT22 #1 (lado quente) sem leitura — aquecimento desligado', 1],
  [2,    'Temperatura do ar ALTA', 1],
  [4,    'Temperatura do ar BAIXA', 1],
  [8,    'Reservatório de água vazio', 0],
  [16,   'Umidade baixa', 0],
  [32,   'Umidade alta', 0],
  [64,   'A lâmpada atingiu o tempo máximo e o terrário ainda está frio', 0],
  [128,  'Configuração inválida: relés travados desligados', 1],
  [256,  'Sensor DHT22 #2 (lado frio) sem leitura — umidade em fallback', 0],
  [512,  'Sonda DS18B20 (superfície/substrato) sem leitura', 0],
  [1024, 'Sonda DS18B20 SUPERAQUECIDA — aquecimento cortado!', 1]
];

const ESP_OFFLINE_MS = 35000;
const NOTIF_PREF_KEY = 'terrario_notif_pref_v3';

// ===================== ESTADO DA APLICAÇÃO =====================
let auth = null, db = null;
let usuarioAtual = null;
let refEstado = null;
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

// ===================== MENSAGENS =====================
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
  if (c.id === 'fusoHorario') return 'UTC' + (n >= 0 ? '+' : '') + Math.round(n);
  return n.toFixed(c.passo < 1 ? 1 : 0) + (c.un ? ' ' + c.un : '');
}

// ===================== NOTIFICAÇÕES (PWA / NAVEGADOR) =====================
function suporteNotif() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function obterPrefNotif() {
  try { return localStorage.getItem(NOTIF_PREF_KEY); } catch (_) { return null; }
}

function salvarPrefNotif(v) {
  try { localStorage.setItem(NOTIF_PREF_KEY, v); } catch (_) {}
}

function atualizarUiNotif() {
  const card = $('cardNotifPrompt');
  const pill = $('btnNotifPill');
  if (!suporteNotif()) {
    card.classList.add('hidden');
    pill.classList.add('hidden');
    return;
  }
  const perm = Notification.permission;
  const pref = obterPrefNotif();

  if (perm === 'granted') {
    card.classList.add('hidden');
    pill.classList.remove('hidden');
    pill.className = 'notif-pill on';
    pill.textContent = '🔔 Alertas ativos';
  } else if (perm === 'denied') {
    card.classList.add('hidden');
    pill.classList.remove('hidden');
    pill.className = 'notif-pill';
    pill.textContent = '🔕 Alertas bloqueados';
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
  }
}

async function dispararNotif(titulo, corpo, tag) {
  if (!suporteNotif() || Notification.permission !== 'granted') return;
  const opts = {
    body: corpo,
    tag: tag || 'terrario-alerta',
    renotify: true
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(titulo, opts);
        return;
      }
    }
  } catch (_) {}
  try { new Notification(titulo, opts); } catch (_) {}
}

async function ativarNotificacoes() {
  if (!suporteNotif()) return;
  try {
    const res = await Notification.requestPermission();
    salvarPrefNotif(res === 'granted' ? 'sim' : 'nao');
    atualizarUiNotif();
    if (res === 'granted') {
      dispararNotif('🌿 Meu Terrário v3', 'Notificações de alerta ativadas com sucesso!', 'terrario-boas-vindas');
    }
  } catch (_) {
    atualizarUiNotif();
  }
}

function verificarAlertasNotif(novoAlarmes) {
  const recemAtivos = novoAlarmes & (~ultAlarmesNotif);
  ultAlarmesNotif = novoAlarmes;
  if (!recemAtivos) return;
  const msgs = AL.filter(a => recemAtivos & a[0]).map(a => a[1]);
  if (msgs.length) {
    const crit = AL.some(a => (recemAtivos & a[0]) && a[2]);
    dispararNotif(crit ? '⚠️ Alerta CRÍTICO no Terrário' : 'ℹ️ Aviso no Terrário', msgs.join(' · '), 'terrario-alarme');
  }
}

// ===================== MEDIDORES E DESENHO DO ESTADO =====================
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
    st.textContent = 'Aguardando primeira sincronização do ESP32…';
    return;
  }
  const agoraSrv = Date.now() + serverOffsetMs;
  const difMs = Math.max(0, agoraSrv - Number(E.ts));
  const seg = Math.round(difMs / 1000);
  if (difMs <= ESP_OFFLINE_MS) {
    dot.className = 'dot-live';
    st.textContent = seg <= 3 ? 'ESP32 online · agora' : ('ESP32 online · há ' + seg + ' s');
    ultOfflineNotif = false;
  } else {
    dot.className = 'dot-live dead';
    const min = Math.floor(seg / 60);
    st.textContent = min >= 1
      ? ('ESP32 offline · última leitura há ' + min + ' min')
      : ('ESP32 sem resposta há ' + seg + ' s');
    if (!ultOfflineNotif && difMs > ESP_OFFLINE_MS + 15000) {
      ultOfflineNotif = true;
      dispararNotif('📡 ESP32 offline', 'O controlador do terrário parou de enviar dados para a nuvem.', 'terrario-offline');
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

  // Ciclo Dia/Noite NTP
  const cp = $('cicloPill');
  if (E.ntpOk) {
    cp.className = 'ciclo-pill ' + (E.ehNoite ? 'noite' : 'dia');
    cp.textContent = (E.ehNoite ? '🌙 Noite' : '☀️ Dia') + ' · ' + (E.horaStr || '--:--') +
      (E.ehNoite && c.quedaNoturna > 0 ? ' (−' + n1(c.quedaNoturna) + '°C)' : '');
  } else {
    cp.className = 'ciclo-pill';
    cp.textContent = '🕒 NTP aguardando…';
  }

  const queda = (E.ntpOk && E.ehNoite) ? (c.quedaNoturna || 0) : 0;
  const tLig  = E.tempAlvoLigar != null ? Number(E.tempAlvoLigar) : Math.max(10, c.tempLigar - queda);
  const tDes  = E.tempAlvoDesligar != null ? Number(E.tempAlvoDesligar) : Math.max(12, c.tempDesligar - queda);
  const tAlB  = Math.max(6, c.tempAlarmeBaixa - queda);

  const dht1Ok = E.dht1Ok !== undefined ? !!E.dht1Ok : (t != null);
  const dht2Ok = !!E.dht2Ok;
  const sondaOk = !!E.sondaOk;

  $('trot').textContent = '🌡️ Temp. Quente' + (E.ntpOk && E.ehNoite ? ' (Noite)' : '');
  $('urot').textContent = (dht1Ok && dht2Ok) ? '💧 Umidade média' : (dht1Ok ? '💧 Umidade (DHT1)' : (dht2Ok ? '💧 Umidade (DHT2)' : '💧 Umidade'));

  gauge('t', t, estT(t, tAlB, tLig, tDes, c.tempAlarmeAlta),
    medidor(t, [[tAlB, 'bad'], [tLig, 'warn'], [tDes, 'ok'], [c.tempAlarmeAlta, 'warn'], [c.tempAlarmeAlta + 3, 'bad']], tAlB - 3, c.tempAlarmeAlta + 3),
    [n1(tAlB) + '°', (E.ntpOk && E.ehNoite ? 'noite ' : 'ideal ') + n1(tLig) + '–' + n1(tDes) + '°', n1(c.tempAlarmeAlta) + '°']);

  const umin = Math.max(0, c.umidAlarmeBaixa - 10);
  const umax = Math.min(100, c.umidAlarmeAlta + 8);
  gauge('u', u, estU(u, c),
    medidor(u, [[c.umidAlarmeBaixa, 'bad'], [c.umidLigar, 'warn'], [c.umidParar, 'ok'], [c.umidAlarmeAlta, 'leaf'], [umax, 'bad']], umin, umax),
    [c.umidAlarmeBaixa + '%', 'alvo ' + c.umidLigar + '–' + c.umidParar + '%', c.umidAlarmeAlta + '%']);

  // Cartões individuais dos 3 sensores + gradiente térmico
  const tQ = E.tempQuente != null ? Number(E.tempQuente) : t;
  const uQ = E.umidQuente != null ? Number(E.umidQuente) : u;
  const tF = E.tempFria != null ? Number(E.tempFria) : null;
  const uF = E.umidFria != null ? Number(E.umidFria) : null;
  const tS = E.tempSonda != null ? Number(E.tempSonda) : null;
  const grad = E.gradiente != null ? Number(E.gradiente) : (dht1Ok && dht2Ok && tQ != null && tF != null ? (tQ - tF) : null);
  const sHot = sondaOk && tS != null && tS >= c.tempSondaMax;
  const gTxt = grad != null ? ('Δ ' + (grad >= 0 ? '+' : '') + grad.toFixed(1) + ' °C') : 'sem gradiente';

  $('sensores').innerHTML =
    '<div class="scard' + (dht1Ok ? '' : ' bad') + '">' +
      '<div class="st">🔥 DHT22 #1 Quente</div>' +
      '<div class="sv">' + (dht1Ok && tQ != null ? (tQ.toFixed(1) + ' °C') : 'Falha') + '</div>' +
      '<div class="ss">' + (dht1Ok && uQ != null ? ('Umid ' + uQ.toFixed(0) + '%') : 'Sensor principal') + '</div>' +
    '</div>' +
    '<div class="scard' + (dht2Ok ? '' : ' warn') + '">' +
      '<div class="st">❄️ DHT22 #2 Frio</div>' +
      '<div class="sv">' + (dht2Ok && tF != null ? (tF.toFixed(1) + ' °C') : 'Falha') + '</div>' +
      '<div class="ss">' + (dht2Ok && uF != null ? ('Umid ' + uF.toFixed(0) + '% · ' + gTxt) : 'Fallback ativo') + '</div>' +
    '</div>' +
    '<div class="scard' + (sHot ? ' bad' : ((!sondaOk && c.usarSonda) ? ' warn' : '')) + '">' +
      '<div class="st">🌡️ Sonda DS18B20</div>' +
      '<div class="sv">' + (sondaOk && tS != null ? (tS.toFixed(1) + ' °C') : (c.usarSonda ? 'Falha' : 'Sem sonda')) + '</div>' +
      '<div class="ss">' + (sHot ? 'SUPERAQUECIDA!' : ('corte ' + n1(c.tempSondaMax) + ' °C')) + '</div>' +
    '</div>';

  // Chips dos 5 relés + reservatório
  $('chips').innerHTML =
    '<span class="chip' + (E.lampada ? ' on' : '') + '">' + (E.lampada ? '🔆' : '💡') + ' Lâmpada ' + (E.lampada ? 'ligada' : 'desligada') + '</span>' +
    '<span class="chip' + (E.bomba ? ' wet' : '') + '">💧 Bomba ' + (E.bomba ? 'ligada' : (c.usarBomba ? 'desligada' : 'não usada')) + '</span>' +
    '<span class="chip' + (E.cooler ? ' cool' : '') + '">🌀 Cooler ' + (E.cooler ? 'ligado' : (c.usarCooler ? 'desligado' : 'desativado')) + '</span>' +
    '<span class="chip' + (E.ledDia ? ' day' : '') + '">☀️ LED Dia ' + (E.ledDia ? 'ligado' : (c.usarLedDia ? 'desligado' : 'desativado')) + '</span>' +
    '<span class="chip' + (E.ledNoite ? ' night' : '') + '">🌙 LED Noite ' + (E.ledNoite ? 'ligado' : (c.usarLedNoite ? 'desligado' : 'desativado')) + '</span>' +
    '<span class="chip' + (E.reservatorio !== false ? '' : ' bad') + '">🪣 Reservatório ' + (E.reservatorio !== false ? 'ok' : 'VAZIO') + '</span>';

  // Alarmes 16 bits
  const alm = Number(E.alarmes || 0);
  let h = '';
  AL.forEach(a => {
    if (alm & a[0]) {
      h += '<div class="al ' + (a[2] ? 'c' : 'a') + '"><span>' + (a[2] ? '⚠️' : 'ℹ️') + '</span><span>' + a[1] + '</span></div>';
    }
  });
  $('als').innerHTML = h;
  verificarAlertasNotif(alm);

  $('rodape').textContent = 'Bomba hoje: ' + (E.bombaHojeS || 0) + ' s · pulsos/h: ' + (E.pulsosHora || 0) +
    ' · LEDs: ' + (MODOS_LED[Math.round(c.modoLed || 0)] || 'Auto NTP');
}

// ===================== FORMULÁRIO DE CONFIGURAÇÃO =====================
function campoHtml(c, p, v) {
  const k = 'f_' + c.id;
  if (c.tipo === 3 || c.tipo === 5) {
    const bloq = (c.tipo === 3 && !p.bomba);
    return '<label class="sw" id="w_' + c.id + '"><span>' + c.rot +
      (bloq ? '<br><small class="mut">Bloqueada para este animal</small>' : '') +
      '</span><input type="checkbox" id="' + k + '" ' + (v[c.id] ? 'checked' : '') + ' ' + (bloq ? 'disabled' : '') + '><span class="tg"></span></label>';
  }
  if (c.tipo === 6) {
    const val = Math.round(v[c.id] || 0);
    return '<div class="campo" id="w_' + c.id + '"><div class="l"><span>' + c.rot + '</span><output id="o_' + c.id + '">' + MODOS_LED[val] + '</output></div>' +
      '<input type="hidden" id="' + k + '" value="' + val + '">' +
      '<div class="seg" id="seg_' + c.id + '">' +
      MODOS_LED.map((m, idx) => '<button type="button" class="seg-b' + (idx === val ? ' on' : '') + '" data-v="' + idx + '">' + m + '</button>').join('') +
      '</div></div>';
  }
  const lo = p.min[c.id], hi = p.max[c.id];
  return '<div class="campo" id="w_' + c.id + '"><div class="l"><span>' + c.rot + '</span><output id="o_' + c.id + '"></output></div>' +
    '<input type="range" id="' + k + '" min="' + lo + '" max="' + hi + '" step="' + c.passo + '" value="' + v[c.id] + '" ' + (lo === hi ? 'disabled' : '') + '>' +
    '<div class="fx"><span>' + fmtOut(c, lo) + '</span><span>faixa permitida' + (lo === hi ? ' (fixo)' : '') + '</span><span>' + fmtOut(c, hi) + '</span></div></div>';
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
    [v.tempSondaMax < v.tempDesligar + 1,      'O limite máximo da sonda DS18B20 precisa ficar pelo menos 1 °C acima do ponto que desliga a lâmpada.'],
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
    '<div><small>Sonda máx.</small><b>' + n1(d.tempSondaMax) + ' °C</b></div>' +
    '<div><small>Bomba</small><b id="fichaBomba">' + (isCustom ? (v.usarBomba ? 'Permitida' : 'Bloqueada') : (p.bomba ? 'Permitida' : 'Bloqueada')) + '</b></div>';
  $('aviso').textContent = p.aviso;
  $('note').className = 'note' + (isCustom ? ' warn' : '');
  $('fontes').textContent = p.fontes && p.fontes !== '—' ? 'Fontes: ' + p.fontes : '';

  const byId = id => C.find(x => x.id === id);
  let h = '';
  GRUPOS.forEach(g => {
    h += '<div class="grp ' + g[1] + '"><h3>' + g[0] + '</h3>';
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

// ===================== ENVIO DE COMANDO PARA O ESP32 (FIREBASE) =====================
async function aplicar() {
  if (!usuarioAtual) return;
  const p = P[SEL];
  const v = lerForm();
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

  const ts = Date.now();
  cmdPendenteTs = ts;
  $('aplicar').disabled = true;
  msg('Enviando comando para a nuvem… aguardando confirmação do ESP32…', 0);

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

// ===================== SELETOR DE ANIMAIS (BOTTOM SHEET) =====================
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

// ===================== AUTENTICAÇÃO E ASSINATURA REALTIME DB =====================
function traduzirErroAuth(code) {
  const mapa = {
    'auth/invalid-email': 'E-mail inválido.',
    'auth/user-not-found': 'Conta não encontrada.',
    'auth/wrong-password': 'Senha incorreta.',
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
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

  db.ref('.info/serverTimeOffset').on('value', snap => {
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
        msg('Rejeitado pelo ESP32: ' + E.cmdErro, 1);
      } else {
        SEL = idx;
        monta(P[SEL], normalizarCfg(E.cfg, P[SEL]));
        msg('Configuração confirmada e aplicada no ESP32!', 0);
      }
      atualizaForm();
    }
  });

  clearInterval(timerStatus);
  timerStatus = setInterval(atualizarStatusConexao, 5000);
}

function encerrarSessaoUi() {
  if (refEstado) { refEstado.off(); refEstado = null; }
  clearInterval(timerStatus);
  usuarioAtual = null;
  E = null;
  formMontado = false;
  cmdPendenteTs = null;
  ultAlarmesNotif = 0;
  ultOfflineNotif = false;
  $('telaPainel').classList.add('hidden');
  $('btnSair').classList.add('hidden');
  $('telaAuth').classList.remove('hidden');
  $('sub').textContent = 'Acesso remoto seguro';
}

// ===================== INICIALIZAÇÃO =====================
function initApp() {
  // Registra Service Worker (PWA)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  firebase.initializeApp(FIREBASE_CONFIG);
  auth = firebase.auth();
  db = firebase.database();

  // Abas Entrar / Criar conta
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
      authMsg('E-mail de redefinição enviado para ' + email + '.', 0);
    } catch (err) {
      authMsg(traduzirErroAuth(err.code), 1);
    }
  };

  $('btnSair').onclick = () => auth.signOut();

  // Notificações
  $('btnNotifSim').onclick = ativarNotificacoes;
  $('btnNotifNao').onclick = () => { salvarPrefNotif('nao'); atualizarUiNotif(); };
  $('btnNotifPill').onclick = () => {
    if (Notification.permission === 'granted') {
      dispararNotif('🌿 Teste de Alerta', 'As notificações do Meu Terrário v3 estão funcionando!', 'terrario-teste');
    } else if (Notification.permission === 'denied') {
      alert('As notificações estão bloqueadas nas configurações do navegador para este site.');
    } else {
      ativarNotificacoes();
    }
  };

  // Controles do painel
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
