// ZAP Runners: la app del equipo, con cuentas (Google o mail) y panel para la coach.
import { initializeApp } from 'firebase/app';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut
} from 'firebase/auth';
import {
  initializeFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, deleteDoc,
  onSnapshot, collection, query, where, serverTimestamp, updateDoc, getDocs, limit, addDoc
} from 'firebase/firestore';

const $ = s => document.querySelector(s);
// Si algo falla, mostramos un cartel con el error para poder mandar captura.
function mostrarError(msg) {
  let el = document.getElementById('error-app');
  if (!el) { el = document.createElement('div'); el.id = 'error-app'; el.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(12px + env(safe-area-inset-top,0px));z-index:99;background:#ff8a7a;color:#111;padding:12px 14px;border-radius:12px;font:600 13px system-ui,sans-serif'; document.body.appendChild(el); el.onclick = () => el.remove(); }
  el.textContent = 'Error: ' + String(msg).slice(0, 220) + ' (tocá para cerrar y mandale captura a Germán)';
}
// "Script error." viene de scripts de otros sitios (Google) y no afecta a la app: no se muestra.
addEventListener('error', e => { if (!e.filename || !e.filename.startsWith(location.origin) || /^Script error/.test(e.message)) return; mostrarError(e.message); });
addEventListener('unhandledrejection', e => { const m = (e.reason && (e.reason.code || e.reason.message)) || e.reason; if (/popup-closed|cancelled-popup|network-request-failed/.test(String(m))) return; mostrarError(m); });
const CFG = window.ZAP_CONFIG || {};
const EMU = new URLSearchParams(location.search).has('emu');
const TZ = 'America/Argentina/Jujuy';
const DIAS_ENTRENO = [1, 2, 4];   // lunes, martes, jueves
const HORA = 20, DURA_MIN = 90;
const NOMBRES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const app = initializeApp(CFG.firebase || {});
const auth = getAuth(app);
auth.languageCode = 'es';
// Sin caché en el celu: con varias pestañas abiertas (cada link de WhatsApp abre una) la caché de Safari puede trabar la app.
const db = initializeFirestore(app, {});
if (EMU) {
  connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, location.hostname, 8080);
}

const BASE = {
  aviso: '', semana: '', plan: [], cuota: '$35.000', cuota_aclaracion: 'por mes',
  promo_enero: '', promo_enero_hasta: '', link_mercadopago: '',
  whatsapp: '5493885705239', instagram: 'zap.runners', facebook: '', strava: '',
  lugar: 'Pista de atletismo de Palpalá, junto a la cancha de hockey, en las tribunitas.',
  mapa: 'https://maps.app.goo.gl/bwqkvwa8uszUjLry7'
};
// Lo de datos.json pisa lo de BASE; lo que Fabi guarda desde su panel pisa a datos.json.
let JSON_ = {}, REMOTO = {}, D = { ...BASE };
const recomponer = () => { D = { ...BASE, ...JSON_, ...REMOTO }; pintarDatos(); };
let yo = null;          // usuario de Firebase
let perfil = null;      // { nombre, email }
let esAdmin = false;
let subs = [];          // escuchas activas, para cortarlas al salir
const cortar = () => { subs.forEach(f => f()); subs = []; };

// ---------- fechas en hora de Jujuy ----------
function ahora() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { dia, min: (+p.hour) * 60 + (+p.minute), fecha: `${p.year}-${p.month}-${p.day}` };
}
function sumarDias(fecha, n) {
  const d = new Date(fecha + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function proximo() {
  const a = ahora(), ini = HORA * 60;
  for (let i = 0; i < 8; i++) {
    const d = (a.dia + i) % 7;
    if (!DIAS_ENTRENO.includes(d)) continue;
    if (i === 0) {
      if (a.min < ini) return { d, i, falta: ini - a.min, fecha: a.fecha };
      if (a.min < ini + DURA_MIN) return { d, i, ahora: true, fecha: a.fecha };
      continue;
    }
    return { d, i, falta: i * 1440 + ini - a.min, fecha: sumarDias(a.fecha, i) };
  }
}
function textoFalta(m) {
  if (m < 60) return `Faltan ${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return `Faltan ${h} h${r ? ` ${r} min` : ''}`;
  const dias = Math.round(m / 1440);
  return `Faltan ${dias} día${dias > 1 ? 's' : ''}`;
}
// Semanas: se identifican por la fecha del lunes (AAAA-MM-DD).
const DIAS_PLAN = [['Lunes', 0], ['Martes', 1], ['Miércoles', 2], ['Jueves', 3], ['Viernes', 4], ['Sábado', 5], ['Domingo', 6]];
const OFF = Object.fromEntries(DIAS_PLAN);
const GRUPOS = [['E/C', 'ec'], ['G1', 'g1'], ['G2', 'g2'], ['V/C', 'vc']];
const tieneAlgo = x => x && (x.titulo || x.detalle || x.ec || x.g1 || x.g2 || x.vc);
function lunesDe(fecha) { const d = new Date(fecha + 'T12:00:00Z'); return sumarDias(fecha, -((d.getUTCDay() + 6) % 7)); }
// De viernes a domingo, la semana que importa es la que viene.
// salvo que Fabi haya cargado algo para lo que queda de esta semana (sábado, domingo).
function semanaActual() {
  const a = ahora(), l = lunesDe(a.fecha);
  if (![5, 6, 0].includes(a.dia)) return l;
  const off = (a.dia + 6) % 7, p = planDe(l) || [];
  return p.some(x => (OFF[x.dia] ?? -1) >= off && tieneAlgo(x)) ? l : sumarDias(l, 7);
}
const diaMes = f => `${+f.slice(8, 10)}/${+f.slice(5, 7)}`;
function tituloSemana(l) {
  const j = sumarDias(l, 6), m1 = MESES[+l.slice(5, 7) - 1], m2 = MESES[+j.slice(5, 7) - 1];
  return m1 === m2 ? `Semana del ${+l.slice(8, 10)} al ${+j.slice(8, 10)} de ${m1}` : `Semana del ${+l.slice(8, 10)} de ${m1} al ${+j.slice(8, 10)} de ${m2}`;
}
function nombreSemana(l) {
  const k = Math.round((new Date(l + 'T12:00:00Z') - new Date(lunesDe(ahora().fecha) + 'T12:00:00Z')) / 6048e5);
  return k === 0 ? 'Esta semana' : k === 1 ? 'Próxima semana' : k === -1 ? 'Semana pasada' : `En ${k} semanas`;
}
const planDe = l => (D.semanas && D.semanas[l]) || null;
const cuandoTxt = p => p.i === 0 ? 'hoy' : p.i === 1 ? 'mañana' : `el ${NOMBRES[p.d].toLowerCase()}`;

// ---------- utilidades ----------
const wa = txt => `https://wa.me/${D.whatsapp}?text=${encodeURIComponent(txt)}`;
const nombre = () => (perfil && perfil.nombre) || '';
// Saludo arriba a la derecha según la hora de Jujuy: buen día / buenas tardes / buenas noches + nombre.
function pintarSaludo() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const s = h >= 6 && h < 12 ? 'Buen día' : h >= 12 && h < 20 ? 'Buenas tardes' : 'Buenas noches';
  const n = nombre().trim().split(/\s+/)[0] || '';
  $('#saludo').textContent = n ? s + ', ' + n : s;
}
setInterval(pintarSaludo, 60000); pintarSaludo();
function toast(t) {
  const el = $('#toast'); el.textContent = t; el.classList.add('ver');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('ver'), 2400);
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fallo(e) {
  console.error(e);
  if (e && e.code === 'permission-denied') { toast('No se pudo guardar: falta actualizar la app en Firebase. Avisale a Germán.'); return; }
  toast(navigator.onLine ? 'No se pudo guardar. Probá de nuevo.' : 'Sin señal. Se guarda cuando vuelva.');
}

// ---------- login ----------
let modoCrear = false;
function errorLogin(e) {
  const m = {
    'auth/invalid-email': 'Ese mail no parece válido.',
    'auth/missing-password': 'Escribí una contraseña.',
    'auth/weak-password': 'La contraseña tiene que tener al menos 6 letras o números.',
    'auth/email-already-in-use': 'Ese mail ya tiene cuenta. Tocá “Ya tengo cuenta” y entrá.',
    'auth/invalid-credential': 'El mail o la contraseña no coinciden.',
    'auth/wrong-password': 'El mail o la contraseña no coinciden.',
    'auth/user-not-found': 'No hay una cuenta con ese mail. Creala con “Es mi primera vez”.',
    'auth/too-many-requests': 'Muchos intentos. Esperá unos minutos.',
    'auth/network-request-failed': 'No hay conexión. Revisá la señal.',
    'auth/popup-closed-by-user': '',
    'auth/cancelled-popup-request': ''
  }[e && e.code];
  $('#login-error').textContent = m === undefined ? 'No se pudo entrar. Probá de nuevo.' : m;
  if (m === undefined) console.error(e);
}
function pintarModo() {
  $('#login-tit').textContent = modoCrear ? 'Creá tu cuenta' : 'Entrá al equipo';
  $('#btn-mail').textContent = modoCrear ? 'Crear cuenta' : 'Entrar';
  $('#btn-modo').textContent = modoCrear ? 'Ya tengo cuenta' : 'Es mi primera vez: crear cuenta';
  $('#in-pass').autocomplete = modoCrear ? 'new-password' : 'current-password';
  $('#btn-olvide').classList.toggle('oculto', modoCrear);
  $('#login-error').textContent = '';
}
$('#btn-modo').addEventListener('click', () => { modoCrear = !modoCrear; pintarModo(); });
// El mail queda guardado en el celu para no tener que escribirlo de nuevo.
try { const m = localStorage.getItem('zap_mail'); if (m) $('#in-mail').value = m; } catch (e) {}
$('#form-mail').addEventListener('submit', async e => {
  e.preventDefault();
  const mail = $('#in-mail').value.trim(), pass = $('#in-pass').value;
  try { localStorage.setItem('zap_mail', mail); } catch (e) {}
  $('#login-error').textContent = '';
  $('#btn-mail').disabled = true;
  try {
    if (modoCrear) await createUserWithEmailAndPassword(auth, mail, pass);
    else await signInWithEmailAndPassword(auth, mail, pass);
  } catch (err) { errorLogin(err); }
  $('#btn-mail').disabled = false;
});
$('#btn-olvide').addEventListener('click', async () => {
  const mail = $('#in-mail').value.trim();
  if (!mail) { $('#login-error').textContent = 'Escribí tu mail arriba y tocá de nuevo.'; $('#in-mail').focus(); return; }
  try { await sendPasswordResetEmail(auth, mail); $('#login-error').textContent = ''; toast('Te mandamos un mail para cambiarla'); }
  catch (err) { errorLogin(err); }
});
$('#btn-google').addEventListener('click', async () => {
  $('#login-error').textContent = '';
  const prov = new GoogleAuthProvider();
  prov.setCustomParameters({ prompt: 'select_account' });
  // Si la app está publicada en el mismo dominio que Firebase, la redirección es lo más confiable en celulares.
  const mismoDominio = CFG.firebase && location.hostname === CFG.firebase.authDomain;
  try {
    if (mismoDominio) await signInWithRedirect(auth, prov);
    else await signInWithPopup(auth, prov);
  } catch (err) { errorLogin(err); }
});
getRedirectResult(auth).catch(errorLogin);
$('#btn-salir').addEventListener('click', () => signOut(auth));

// ---------- nombre ----------
function pedirNombre(obligatorio) {
  const hoja = $('#hoja-nombre'), inp = $('#in-nombre');
  inp.value = nombre() || (yo && yo.displayName ? yo.displayName.split(' ')[0] : '');
  hoja.dataset.obligatorio = obligatorio ? '1' : '';
  hoja.classList.add('ver');
  setTimeout(() => inp.focus(), 60);
}
$('#btn-guardar-nombre').addEventListener('click', async () => {
  const n = $('#in-nombre').value.trim().slice(0, 40);
  if (!n) { $('#in-nombre').focus(); return; }
  perfil = { ...(perfil || {}), nombre: n, email: (yo.email || '').toLowerCase() };
  pintarSaludo();
  $('#hoja-nombre').classList.remove('ver');
  pintarYo();
  try { await setDoc(doc(db, 'usuarios', yo.uid), { nombre: n, email: perfil.email, creado: perfil.creado || serverTimestamp() }, { merge: true }); }
  catch (e) { fallo(e); }
});
$('#hoja-nombre').addEventListener('click', e => {
  if (e.target.id === 'hoja-nombre' && !e.currentTarget.dataset.obligatorio) e.currentTarget.classList.remove('ver');
});
$('#btn-nombre').addEventListener('click', () => pedirNombre(false));

// ---------- inicio: próximo entreno y "voy" ----------
let voyAnotado = false;
function pintarProximo() {
  const p = proximo(), a = ahora();
  $('#prox-etq').textContent = p.ahora ? 'Ahora mismo' : 'Próximo entreno';
  $('#prox-dia').textContent = p.i === 0 ? 'Hoy' : p.i === 1 ? 'Mañana' : NOMBRES[p.d];
  $('#prox-falta').textContent = p.ahora ? '¡Estamos entrenando en la pista!' : textoFalta(p.falta) + (p.i > 1 ? '' : ` · ${NOMBRES[p.d]}`);
  document.querySelectorAll('.dia').forEach(el => el.classList.toggle('hoy', +el.dataset.d === a.dia));
}
function pintarVoy() {
  const b = $('#btn-voy');
  b.lastChild.textContent = voyAnotado ? ' Anotado ✓' : ' Voy al entreno';
  $('#voy-estado').textContent = voyAnotado ? `Fabi ya sabe que vas ${cuandoTxt(proximo())}. Si no podés, tocá de nuevo para bajarte.` : '';
}
let voyFecha = null;
function escucharVoy() {
  const f = proximo().fecha;
  if (!yo || f === voyFecha) return;
  voyFecha = f;
  if (escucharVoy.off) escucharVoy.off();
  escucharVoy.off = onSnapshot(doc(db, 'registros', `${f}_voy_${yo.uid}`), s => { voyAnotado = s.exists(); pintarVoy(); }, () => {});
  subs.push(escucharVoy.off);
}
$('#btn-voy').addEventListener('click', async e => {
  e.preventDefault();
  if (!nombre()) return pedirNombre(true);
  const p = proximo(), ref = doc(db, 'registros', `${p.fecha}_voy_${yo.uid}`);
  voyAnotado = !voyAnotado; pintarVoy();
  try {
    if (voyAnotado) { await setDoc(ref, { uid: yo.uid, nombre: nombre(), tipo: 'voy', fecha: p.fecha, creado: serverTimestamp() }); toast(`¡Anotado para ${cuandoTxt(p)}! ⚡`); }
    else { await deleteDoc(ref); toast('Listo, te bajaste'); }
  } catch (err) { voyAnotado = !voyAnotado; pintarVoy(); fallo(err); }
});

// ---------- constancia ----------
let misFui = [];
$('#btn-fui').addEventListener('click', async () => {
  if (!nombre()) return pedirNombre(true);
  const f = ahora().fecha;
  if (misFui.includes(f)) { toast('Ya está sumado hoy ⚡'); return; }
  try {
    await setDoc(doc(db, 'registros', `${f}_fui_${yo.uid}`), { uid: yo.uid, nombre: nombre(), tipo: 'fui', fecha: f, creado: serverTimestamp() });
    toast('¡Sumado! Bien ahí ⚡');
  } catch (err) { fallo(err); }
});
function pintarYo() {
  $('#hola').textContent = nombre() ? `Hola, ${nombre()}` : 'Hola';
  $('#pie-cuenta').textContent = yo ? `Entraste como ${yo.email || 'invitado'}` : '';
  const hoy = ahora().fecha;
  $('#st-mes').textContent = misFui.filter(f => f.slice(0, 7) === hoy.slice(0, 7)).length;
  $('#st-total').textContent = misFui.length;
  const base = new Date(hoy + 'T12:00:00Z');
  const lunes = new Date(base); lunes.setUTCDate(base.getUTCDate() - ((base.getUTCDay() + 6) % 7));
  const cont = $('#semanas'); cont.innerHTML = '';
  for (let s = 7; s >= 0; s--) {
    const ini = new Date(lunes); ini.setUTCDate(lunes.getUTCDate() - s * 7);
    const fin = new Date(ini); fin.setUTCDate(ini.getUTCDate() + 7);
    const k = misFui.filter(f => { const d = new Date(f + 'T12:00:00Z'); return d >= ini && d < fin; }).length;
    const sp = document.createElement('span');
    if (k >= 3) sp.className = 'on'; else if (k > 0) sp.className = 'medio';
    sp.title = `${k} entreno${k === 1 ? '' : 's'}`;
    cont.appendChild(sp);
  }
  pintarStats();
}

// ---------- cuota ----------
let miPago = null;
const mesActual = () => ahora().fecha.slice(0, 7);
const nombreMes = m => MESES[+m.slice(5, 7) - 1];
function pintarPago() {
  const b = $('#btn-pague'), e = $('#pago-estado'), mes = nombreMes(mesActual());
  b.classList.toggle('oculto', !!miPago);
  e.textContent = !miPago ? '' : miPago.estado === 'confirmado' ? `✓ Cuota de ${mes} confirmada por Fabi. ¡Gracias!` : `Le avisaste a Fabi que pagaste ${mes}. Falta que lo confirme.`;
}
$('#btn-pague').addEventListener('click', async () => {
  if (!nombre()) return pedirNombre(true);
  const mes = mesActual();
  try {
    await setDoc(doc(db, 'pagos', `${mes}_${yo.uid}`), { uid: yo.uid, nombre: nombre(), mes, estado: 'avisado', avisado: serverTimestamp() });
    toast('Listo, Fabi ya lo ve en su panel');
  } catch (err) { fallo(err); }
});

// ---------- plan (lo ve el corredor) ----------
let semVer = null;
function botonesSemana(cont, sel, lista, alElegir) {
  cont.innerHTML = lista.map(l => `<button type="button" data-l="${l}" aria-pressed="${l === sel}">${nombreSemana(l)}${planDe(l) && planDe(l).length ? '<span class="punto"></span>' : ''}<small>${diaMes(l)} al ${diaMes(sumarDias(l, 6))}</small></button>`).join('');
  cont.onclick = e => { const b = e.target.closest('button[data-l]'); if (b) alElegir(b.dataset.l); };
}
function pintarPlan() {
  // Si está escribiendo un comentario, no redibujamos (se perdería lo que escribe).
  const act = document.activeElement;
  if (act && act.closest && act.closest('#plan') && act.tagName === 'TEXTAREA') { pintarPlan.pend = true; return; }
  const base = semanaActual();
  if (!semVer) semVer = base;
  // El corredor ve esta semana y las que Fabi ya dejó cargadas (hasta 4 adelante).
  const lista = [0, 1, 2, 3].map(k => sumarDias(base, 7 * k)).filter((l, i) => i === 0 || (planDe(l) && planDe(l).some(tieneAlgo)));
  if (!lista.includes(semVer)) semVer = base;
  botonesSemana($('#semsel'), semVer, lista, l => { semVer = l; pintarPlan(); });
  $('#semsel').classList.toggle('oculto', lista.length < 2);
  $('#semana').textContent = tituloSemana(semVer);
  const g = (perfil && perfil.grupo) || '';
  $('#mi-grupo-txt').innerHTML = g ? `Tu grupo: <b style="color:var(--lima)">${g}</b>. Lo tuyo aparece resaltado.` : 'Elegí tu grupo en <a href="#ficha" data-ir="ficha" style="color:var(--lima)">Ficha personal</a> para ver lo tuyo resaltado.';
  const hoy = ahora().fecha, plan = $('#plan'); plan.innerHTML = '';
  const dias = (planDe(semVer) || (semVer === base && !D.semanas && D.plan && D.plan.length ? D.plan : [])).filter(tieneAlgo)
    .sort((a, b) => (OFF[a.dia] ?? 9) - (OFF[b.dia] ?? 9));
  if (!dias.length) { plan.innerHTML = '<div class="card"><p style="margin:0;color:#cfcfcb">Fabi todavía no cargó el plan de esta semana. Mientras tanto, ¡nos vemos en la pista a las 20:00! ⚡</p></div>'; return; }
  dias.forEach(p => {
    const off = OFF[p.dia] ?? 0, fecha = sumarDias(semVer, off), esHoy = fecha === hoy;
    const c = document.createElement('div'); c.className = 'card';
    const bloques = GRUPOS.filter(([, k]) => p[k]).map(([t, k]) =>
      `<div class="bloque${g && g.toLowerCase() === k ? ' mio' : ''}"><b>${t}</b><span>${esc(p[k])}</span></div>`).join('');
    const yaCom = misComent[fecha] || '';
    c.innerHTML = `<div class="plan-dia${esHoy ? ' hoy' : ''}"><div class="etiqueta"></div>${p.titulo ? '<h3></h3>' : ''}${p.detalle ? '<p></p>' : ''}${bloques ? `<div class="bloques">${bloques}</div>` : ''}</div>
      <div class="coment"><textarea placeholder="Escribí tu comentario: cómo te fue, si te dolió algo…" maxlength="500" data-fecha="${fecha}" aria-label="Comentario del ${p.dia}">${esc(yaCom)}</textarea>
      <div class="fila-btn"><span class="ok">${yaCom ? '✓ Fabi ya lo puede leer' : ''}</span><button class="mini lima" data-comentar="${fecha}">Guardar comentario</button></div></div>`;
    c.querySelector('.etiqueta').textContent = `${p.dia} ${diaMes(fecha)}${DIAS_ENTRENO.includes((off + 1) % 7) ? ' · 20:00' : ''}`;
    if (esHoy) c.querySelector('.etiqueta').insertAdjacentHTML('beforeend', '<span class="chip">Hoy</span>');
    if (p.titulo) c.querySelector('h3').textContent = p.titulo;
    if (p.detalle) c.querySelector('p').textContent = p.detalle;
    plan.appendChild(c);
  });
}
let misComent = {};
$('#plan').addEventListener('focusout', () => setTimeout(() => { if (pintarPlan.pend && !(document.activeElement && document.activeElement.closest('#plan'))) { pintarPlan.pend = false; pintarPlan(); } }, 300));
$('#plan').addEventListener('click', async e => {
  const b = e.target.closest('[data-comentar]'); if (!b) return;
  if (!nombre()) return pedirNombre(true);
  const f = b.dataset.comentar, t = b.closest('.coment').querySelector('textarea').value.trim().slice(0, 500);
  const ref = doc(db, 'comentarios', `${f}_${yo.uid}`);
  try {
    if (t) await setDoc(ref, { uid: yo.uid, nombre: nombre(), fecha: f, texto: t, creado: serverTimestamp() });
    else await deleteDoc(ref);
    misComent[f] = t; b.blur(); pintarPlan.pend = false; pintarPlan();
    toast(t ? 'Comentario guardado. Fabi lo ve en su panel ⚡' : 'Comentario borrado');
  } catch (err) { fallo(err); }
});
$('#plan-seg').addEventListener('click', e => {
  const b = e.target.closest('button[data-t]'); if (!b) return;
  $('#plan-seg').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
  $('#plan-rutina').classList.toggle('oculto', b.dataset.t !== 'rutina');
  $('#plan-contenidos').classList.toggle('oculto', b.dataset.t !== 'contenidos');
  if (b.dataset.t === 'contenidos') marcarVisto('contenido');
});

// ---------- datos (plan, aviso, cuota) ----------
function pintarDatos() {
  const a = ahora();
  $('#aviso').textContent = D.aviso;
  $('#card-aviso').classList.toggle('oculto', !D.aviso);
  $('#lugar').textContent = D.lugar;
  $('#btn-mapa').href = D.mapa;
  pintarPlan();
  $('#cuota').textContent = D.cuota;
  $('#cuota-acl').textContent = D.cuota_aclaracion;
  const pagar = $('#btn-pagar');
  if (D.link_mercadopago) { pagar.href = D.link_mercadopago; pagar.textContent = 'Pagar con Mercado Pago'; }
  else { pagar.href = wa(`Hola Fabi! Soy ${nombre()}. ¿Me pasás los datos para pagar la cuota?`); pagar.textContent = 'Pedir datos para pagar'; }
  const vigente = D.promo_enero && (!D.promo_enero_hasta || a.fecha <= D.promo_enero_hasta);
  $('#card-enero').classList.toggle('oculto', !vigente);
  $('#promo-enero').textContent = D.promo_enero;
  const st = $('#btn-strava');
  st.classList.toggle('oculto', !D.strava);
  if (D.strava) st.href = D.strava;
  $('#strava-sin-link').classList.toggle('oculto', !!D.strava);
  const links = [
    { t: 'WhatsApp de Fabi', s: 'Consultas y avisos', u: `https://wa.me/${D.whatsapp}`, i: '<path d="M4 20l1.3-4A8 8 0 1 1 8.4 19z"/>' },
    D.instagram && { t: 'Instagram', s: '@' + D.instagram, u: `https://instagram.com/${D.instagram}`, i: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".8" fill="currentColor"/>' },
    D.facebook && { t: 'Facebook', s: 'ZAP Runners', u: D.facebook, i: '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4V8z"/>' },
    D.strava && { t: 'Strava', s: 'Club ZAP Runners', u: D.strava, i: '<path d="M10 3l5 10h-3l-2-4-2 4H5zM14 15l2 4 2-4"/>' }
  ].filter(Boolean);
  $('#links').innerHTML = '<div class="etiqueta" style="margin-bottom:4px">Contacto</div>' + links.map(l =>
    `<a href="${esc(l.u)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">${l.i}</svg><span>${esc(l.t)}<small>${esc(l.s)}</small></span></a>`).join('');
  if (esAdmin) llenarEditor();
}
fetch('datos.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject()).then(j => { JSON_ = j; recomponer(); }).catch(() => {});

// ---------- plan de fin de año (solo en el panel de Fabi; se borra solo el 1/1/2027) ----------
const FDA = [
  ['Confirmar fecha de ZAP Conecta (sáb 26 o dom 27)', 'Avisá a German para el flyer'],
  ['Hablar con Bomberos por ZAP Ilumina (mar 29)', 'Horario, recorrido de 3,5 km y quién recibe los caramelos'],
  ['Definir recorridos y seguridad', 'Pozo de Forestal 13-14 km y el urbano: chaleco o luz, alguien adelante y atrás, agua'],
  ['Escribirle a los que entrenaron con vos este año', 'Mensaje corto e invitación a los dos eventos'],
  ['Publicar los flyers de los dos eventos', 'Instagram, Facebook, estados y grupos de WhatsApp'],
  ['Contarlo en los entrenos del 21, 22 y 28', 'Bolsa de caramelos cada 2 y algo luminoso o navideño'],
  ['Hacer los dos eventos y sacar fotos', 'Sin caras hasta el 1 de enero'],
  ['Cerrar el año: agradecer y empujar enero', 'Inscribite en enero y pagás solo $25.000'],
];
function pintarFDA() {
  const caja = $('#p-findeano');
  if (!caja) return;
  if (ahora().fecha >= '2027-01-01') { caja.remove(); return; }
  let ok = {};
  try { ok = JSON.parse(localStorage.getItem('zap_fda') || '{}'); } catch (e) {}
  $('#p-fda').innerHTML = FDA.map(([t, d], i) => `<li class="${ok[i] ? 'hecho' : ''}"><label><input type="checkbox" data-fda="${i}"${ok[i] ? ' checked' : ''}><span>${esc(t)}<small>${esc(d)}</small></span></label></li>`).join('');
}
$('#p-fda').addEventListener('change', e => {
  const c = e.target.closest('[data-fda]'); if (!c) return;
  let ok = {};
  try { ok = JSON.parse(localStorage.getItem('zap_fda') || '{}'); } catch (e2) {}
  ok[c.dataset.fda] = c.checked;
  try { localStorage.setItem('zap_fda', JSON.stringify(ok)); } catch (e2) {}
  pintarFDA();
});

// ---------- panel de la coach ----------
let panelEditando = false;
const P = { voy: [], fuiMes: [], pagos: [], usuarios: [] };
function escucharPanel() {
  const p = proximo(), mes = mesActual();
  $('#p-voy-tit').textContent = `Próximo entreno: ${p.i === 0 ? 'hoy' : p.i === 1 ? 'mañana' : NOMBRES[p.d].toLowerCase()}`;
  $('#p-mes-nom').textContent = nombreMes(mes);
  document.querySelectorAll('.p-mes-nom2').forEach(el => el.textContent = nombreMes(mes));
  const on = (q, k) => subs.push(onSnapshot(q, s => { P[k] = s.docs.map(d => ({ id: d.id, ...d.data() })); pintarPanel(); }, err => console.error(k, err)));
  on(query(collection(db, 'registros'), where('fecha', '==', p.fecha)), 'voy');
  on(query(collection(db, 'registros'), where('fecha', '>=', mes + '-01'), where('fecha', '<=', mes + '-31')), 'fuiMes');
  on(query(collection(db, 'pagos'), where('mes', '==', mes)), 'pagos');
  on(collection(db, 'usuarios'), 'usuarios');
  subs.push(onSnapshot(collection(db, 'mensajes'), s => { MSJ_TODOS = s.docs.map(d => ({ id: d.id, ...d.data() })); pintarChatsPanel(); }, e => console.error('chats', e)));
  subs.push(onSnapshot(query(collection(db, 'comentarios'), where('fecha', '>=', sumarDias(lunesDe(ahora().fecha), -7))), s => { COMENT = s.docs.map(d => d.data()); pintarComentPanel(); }, e => console.error('coment', e)));
}
function pintarPanel() {
  const voy = P.voy.filter(r => r.tipo === 'voy').sort((a, b) => a.nombre.localeCompare(b.nombre));
  $('#p-voy-n').textContent = voy.length;
  pintarFichasPanel();
  $('#p-voy').innerHTML = voy.length ? voy.map(r => `<li><span>${esc(r.nombre)}</span></li>`).join('') : '<li class="vacio">Todavía nadie avisó.</li>';

  const corredores = P.usuarios.filter(u => u.id !== (yo && yo.uid));
  const cuenta = {};
  corredores.forEach(u => { cuenta[u.id] = { nombre: u.nombre || u.email || 'Sin nombre', n: 0 }; });
  P.fuiMes.filter(r => r.tipo === 'fui').forEach(r => { (cuenta[r.uid] = cuenta[r.uid] || { nombre: r.nombre, n: 0 }).n++; });
  const filas = Object.values(cuenta).sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre));
  $('#p-asist').innerHTML = filas.length ? filas.map(f => `<li><span>${esc(f.nombre)}</span><span class="n">${f.n}</span></li>`).join('') : '<li class="vacio">Sin datos todavía.</li>';

  const pagos = Object.fromEntries(P.pagos.map(p => [p.uid, p]));
  const gente = corredores.map(u => ({ uid: u.id, nombre: u.nombre || u.email || 'Sin nombre', pago: pagos[u.id] }))
    .sort((a, b) => (a.pago ? (a.pago.estado === 'confirmado' ? 2 : 0) : 1) - (b.pago ? (b.pago.estado === 'confirmado' ? 2 : 0) : 1) || a.nombre.localeCompare(b.nombre));
  $('#p-pagos-ok').textContent = P.pagos.filter(p => p.estado === 'confirmado').length;
  $('#p-pagos-tot').textContent = gente.length;
  $('#p-pagos').innerHTML = gente.map(g => {
    let der, nota = '';
    if (!g.pago) { nota = ' <span class="tag">Sin pagar</span>'; der = `<button class="mini gris" data-marcar="${esc(g.uid)}" data-nombre="${esc(g.nombre)}">Marcar pagó</button>`; }
    else if (g.pago.estado === 'confirmado') der = '<span class="tag ok">Pagó ✓</span>';
    else { nota = ' <span class="tag av">Avisó</span>'; der = `<button class="mini lima" data-confirmar="${esc(g.pago.id)}">Confirmar</button>`; }
    return `<li><span>${esc(g.nombre)}${nota}</span>${der}</li>`;
  }).join('') || '<li class="vacio">Todavía no hay corredores registrados.</li>';
}
$('#p-pagos').addEventListener('click', async e => {
  const c = e.target.closest('[data-confirmar]'), m = e.target.closest('[data-marcar]');
  try {
    if (c) await updateDoc(doc(db, 'pagos', c.dataset.confirmar), { estado: 'confirmado' });
    if (m) {
      const mes = mesActual();
      await setDoc(doc(db, 'pagos', `${mes}_${m.dataset.marcar}`), { uid: m.dataset.marcar, nombre: m.dataset.nombre, mes, estado: 'confirmado', avisado: serverTimestamp() });
    }
  } catch (err) { fallo(err); }
});
let semEdit = null, avisoEditando = false;
function llenarEditor() {
  if (!avisoEditando) $('#e-aviso').value = D.aviso || '';
  if (panelEditando) return;
  const hoyL = lunesDe(ahora().fecha);
  if (!semEdit) semEdit = semanaActual();
  const lista = [0, 1, 2, 3, 4].map(k => sumarDias(hoyL, 7 * k));
  if (!lista.includes(semEdit)) semEdit = lista[0];
  botonesSemana($('#e-semsel'), semEdit, lista, l => {
    if (panelEditando && !confirmarCambio()) return;
    semEdit = l; panelEditando = false; llenarEditor();
  });
  const plan = planDe(semEdit) || [];
  $('#e-plan').innerHTML = DIAS_PLAN.map(([d, off], i) => {
    const p = plan.find(x => x.dia === d) || {};
    const entreno = DIAS_ENTRENO.includes((off + 1) % 7);
    return `<details class="e-dia"${entreno || tieneAlgo(p) ? ' open' : ''}><summary>${d} ${diaMes(sumarDias(semEdit, off))}<small>${tieneAlgo(p) ? 'cargado' : entreno ? '' : 'opcional'}</small></summary>
      <input type="text" id="e-t${i}" placeholder="Título (ej. Pasadas)" value="${esc(p.titulo || '')}">
      ${GRUPOS.map(([t, k]) => `<div class="e-g"><b>${t}</b><textarea id="e-${k}${i}" placeholder="${t === 'E/C' ? 'Entrada en calor' : t === 'V/C' ? 'Vuelta a la calma' : 'Qué hace el ' + t}">${esc(p[k] || '')}</textarea></div>`).join('')}
      <textarea id="e-d${i}" placeholder="Notas para todos (opcional)">${esc(p.detalle || '')}</textarea></details>`;
  }).join('');
  $('#btn-guardar-plan').textContent = `Guardar ${nombreSemana(semEdit).toLowerCase()}`;
}
// Si cambia de semana sin guardar, avisamos con un cartel propio (sin ventanas del navegador).
let avisoCambio = 0;
function confirmarCambio() {
  if (Date.now() - avisoCambio < 4000) return true;
  avisoCambio = Date.now(); toast('No guardaste. Tocá de nuevo para descartar'); return false;
}
$('#e-aviso').addEventListener('input', () => { avisoEditando = true; });
$('#e-plan').addEventListener('input', () => { panelEditando = true; });
$('#btn-guardar-aviso').addEventListener('click', async () => {
  try {
    await setDoc(doc(db, 'config', 'app'), { aviso: $('#e-aviso').value.trim() }, { merge: true });
    avisoEditando = false; toast('Aviso guardado ⚡');
  } catch (err) { fallo(err); }
});
$('#btn-guardar-plan').addEventListener('click', async () => {
  const plan = DIAS_PLAN.map(([dia], i) => {
    const x = { dia, titulo: $('#e-t' + i).value.trim(), detalle: $('#e-d' + i).value.trim() };
    GRUPOS.forEach(([, k]) => { x[k] = $(`#e-${k}${i}`).value.trim(); });
    return x;
  }).filter(tieneAlgo);
  try {
    await setDoc(doc(db, 'config', 'app'), { semanas: { [semEdit]: plan } }, { merge: true });
    panelEditando = false;
    toast(`${nombreSemana(semEdit)}: guardada ⚡`);
  } catch (err) { fallo(err); }
});

// ---------- utilidades de fechas y "visto" ----------
const ms = t => (t && t.toMillis ? t.toMillis() : (t && t.seconds ? t.seconds * 1000 : Date.now()));
function fechaCorta(t) {
  return new Intl.DateTimeFormat('es-AR', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms(t)));
}
function fechaLarga(f) { // AAAA-MM-DD
  const d = new Date(f + 'T12:00:00Z');
  return `${NOMBRES[d.getUTCDay()]} ${+f.slice(8, 10)} de ${MESES[+f.slice(5, 7) - 1]}`;
}
const visto = k => { try { return +localStorage.getItem('zap_visto_' + k) || 0; } catch (e) { return 0; } };
function marcarVisto(k) { try { localStorage.setItem('zap_visto_' + k, Date.now()); } catch (e) {} pintarMenu(); }
const linkSeguro = u => /^https?:\/\//i.test(u || '') ? u : '';
const ICO = {
  inicio: '<path transform="translate(2.6 2.6) scale(.1235)" d="M0,0L152,0L106,46L161,46L100,107L152,107L152,153L0,153L46,107L-9,107L52,46L0,46Z" fill="currentColor" stroke="none"/>',
  plan: '<rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>',
  avisos: '<path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"/>',
  notas: '<path d="M5 3h10l4 4v14H5z"/><path d="M9 11h6M9 15h6"/>',
  cartelera: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21l4-4 4 4"/>',
  mensajes: '<path d="M4 5h16v11H9l-5 4z"/>',
  ficha: '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M8 17c1-2 2.4-3 4-3s3 1 4 3"/>',
  carreras: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  pagos: '<rect x="2.5" y="5.5" width="19" height="13" rx="3"/><circle cx="12" cy="12" r="2.5"/>',
  stats: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  cuota: '<path d="M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  yo: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  reloj: '<circle cx="12" cy="12" r="6"/><path d="M12 9v3l2 1M9 2h6M9 22h6"/>',
  fabi: '<path d="M12 2l2.5 5 5.5.8-4 3.9.9 5.5L12 14.6 7.1 17.2l.9-5.5-4-3.9 5.5-.8z"/>'
};
const svg = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${ICO[k]}</svg>`;

// ---------- menú lateral ----------
const MENU = [['inicio', 'Inicio'], ['plan', 'Plan actual'], ['avisos', 'Notificaciones'], ['notas', 'Notas de profesionales'], ['cartelera', 'Cartelera'],
  ['mensajes', 'Mensajes a Fabi'], ['ficha', 'Ficha personal'], ['carreras', 'Carreras'], ['pagos', 'Mis pagos'], ['stats', 'Estadísticas'],
  ['-'], ['cuota', 'Cuota y promos'], ['reloj', 'Vincular mi reloj'], ['yo', 'Mi cuenta'], ['fabi', 'Panel de Fabi']];
let vistaActual = 'inicio';
function sinLeer() {
  const n = { avisos: PUBS.filter(p => p.tipo === 'notificacion' && ms(p.creado) > visto('notificacion')).length,
    notas: PUBS.filter(p => p.tipo === 'nota' && ms(p.creado) > visto('nota')).length,
    cartelera: PUBS.filter(p => p.tipo === 'cartelera' && ms(p.creado) > visto('cartelera')).length,
    mensajes: MSJ.filter(m => m.de === 'coach' && ms(m.creado) > visto('mensajes')).length };
  if (esAdmin) n.fabi = chatsSinLeer();
  return n;
}
function pintarMenu() {
  const n = sinLeer();
  $('#menu-items').innerHTML = MENU.filter(([v]) => v !== 'fabi' || esAdmin).map(([v, t]) => v === '-' ? '<hr>' :
    `<button class="item" data-ir="${v}"${v === vistaActual ? ' aria-current="page"' : ''}>${svg(v)}${t}${n[v] ? `<span class="cuenta">${n[v]}</span>` : ''}</button>`).join('') +
    '<hr><button class="item" id="menu-salir">' + svg('yo') + 'Cerrar sesión</button>';
  const tot = Object.values(n).reduce((a, b) => a + b, 0);
  $('#menu-badge').textContent = tot > 9 ? '9+' : tot;
  $('#menu-badge').classList.toggle('oculto', !tot);
}
$('#btn-menu').addEventListener('click', () => { pintarMenu(); $('#menu').classList.add('ver'); });
$('#menu').addEventListener('click', e => {
  if (e.target.closest('[data-cerrar]')) $('#menu').classList.remove('ver');
  if (e.target.closest('#menu-salir')) { $('#menu').classList.remove('ver'); signOut(auth); }
});
// Cualquier botón con data-ir lleva a esa sección (menú, accesos directos).
document.addEventListener('click', e => {
  const b = e.target.closest('[data-ir]'); if (!b) return;
  e.preventDefault(); $('#menu').classList.remove('ver');
  const v = b.dataset.ir;
  if (v === 'reloj') { ir('yo'); setTimeout(() => $('#card-reloj').scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); return; }
  ir(v);
});
document.querySelectorAll('[data-cerrar-hoja]').forEach(b => b.addEventListener('click', () => b.closest('.hoja').classList.remove('ver')));
document.querySelectorAll('.hoja').forEach(h => { if (h.id !== 'hoja-nombre') h.addEventListener('click', e => { if (e.target === h) h.classList.remove('ver'); }); });

// ---------- publicaciones: notificaciones, cartelera, notas, contenidos ----------
let PUBS = [];
const VACIOS = {
  notificacion: ['avisos', 'No hay notificaciones', 'Acá vas a encontrar los avisos que mande Fabi.'],
  cartelera: ['cartelera', 'La cartelera está vacía', 'Acá van a aparecer salidas, sorteos, ropa y eventos.'],
  nota: ['notas', 'Todavía no hay notas', 'Acá van a aparecer consejos de nutrición, kinesiología y más.'],
  contenido: ['plan', 'Todavía no hay contenidos', 'Acá van a aparecer videos y ejercicios del plan.']
};
function pintarPubs() {
  Object.keys(VACIOS).forEach(tipo => {
    const el = $('#lista-' + tipo), v = visto(tipo);
    const l = PUBS.filter(p => p.tipo === tipo).sort((a, b) => ms(b.creado) - ms(a.creado));
    if (!l.length) { const [i, t, s2] = VACIOS[tipo]; el.innerHTML = `<div class="vacio-grande">${svg(i)}<b>${t}</b>${s2}</div>`; return; }
    el.innerHTML = l.map(p => {
      const u = linkSeguro(p.link);
      return `<div class="card pub"><h3 style="font-size:19px">${esc(p.titulo || '')}${ms(p.creado) > v ? '<span class="nuevo">NUEVO</span>' : ''}</h3>
      <div class="meta">${p.autor ? esc(p.autor) + ' · ' : ''}${fechaCorta(p.creado)}</div>${p.texto ? `<p>${esc(p.texto)}</p>` : ''}
      ${u ? `<div class="botones"><a class="btn borde" href="${esc(u)}" target="_blank" rel="noopener">${/youtu/.test(u) ? 'Ver video' : 'Abrir link'}</a></div>` : ''}</div>`;
    }).join('');
  });
  if (esAdmin) pintarPubsPanel();
  pintarMenu();
}

// ---------- mensajes a Fabi ----------
let MSJ = [];
function burbujas(lista, yoSoyCoach) {
  return lista.slice().sort((a, b) => ms(a.creado) - ms(b.creado)).map(m => {
    const mio = yoSoyCoach ? m.de === 'coach' : m.de === 'corredor';
    return `<div class="burbuja ${mio ? 'yo' : 'otro'}">${esc(m.texto)}<small>${mio ? '' : (m.de === 'coach' ? 'Fabi · ' : esc(m.nombre) + ' · ')}${fechaCorta(m.creado)}</small></div>`;
  }).join('');
}
function pintarChat() {
  $('#chat').innerHTML = MSJ.length ? burbujas(MSJ, false) : `<div class="vacio-grande">${svg('mensajes')}<b>Escribile a Fabi</b>Consultas sobre el plan, dolores, si vas a faltar… Te responde por acá.</div>`;
  if (vistaActual === 'mensajes') marcarVisto('mensajes'); else pintarMenu();
}
$('#btn-msj').addEventListener('click', async () => {
  if (!nombre()) return pedirNombre(true);
  const t = $('#in-msj').value.trim().slice(0, 1000); if (!t) return;
  $('#in-msj').value = '';
  try { await addDoc(collection(db, 'mensajes'), { uid: yo.uid, nombre: nombre(), texto: t, de: 'corredor', creado: serverTimestamp() }); scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); }
  catch (err) { $('#in-msj').value = t; fallo(err); }
});

// ---------- ficha personal ----------
const FICHA = ['apellido', 'nacimiento', 'telefono', 'grupo', 'objetivo', 'salud', 'obra', 'talle', 'emergencia'];
const FICHA_TXT = { apellido: 'Apellido', nacimiento: 'Nacimiento', telefono: 'Teléfono', grupo: 'Grupo', objetivo: 'Objetivo', salud: 'Salud', obra: 'Obra social', talle: 'Talle', emergencia: 'Emergencia', email: 'Mail' };
let fichaEditando = false;
// Con la ficha cargada se muestra un recuadro lima chiquito; el formulario aparece solo al tocar "Editar".
function llenarFicha() {
  $('#f-nombre').value = nombre();
  FICHA.forEach(k => { $('#f-' + k).value = (perfil && perfil[k]) || ''; });
  const cargada = !!(perfil && FICHA.some(k => perfil[k]));
  $('#ficha-resumen').classList.toggle('oculto', !cargada || fichaEditando);
  $('#ficha-form').classList.toggle('oculto', cargada && !fichaEditando);
  if (cargada) $('#ficha-resumen-txt').textContent = [[nombre(), perfil.apellido].filter(Boolean).join(' '), perfil.grupo && 'Grupo ' + perfil.grupo, perfil.emergencia && 'Emergencia cargada'].filter(Boolean).join(' · ');
}
$('#btn-ficha-editar').addEventListener('click', () => { fichaEditando = true; llenarFicha(); });
$('#btn-ficha').addEventListener('click', async () => {
  const n = $('#f-nombre').value.trim().slice(0, 40);
  if (!n) { $('#f-nombre').focus(); toast('Poné tu nombre'); return; }
  const datos = { nombre: n, email: (yo.email || '').toLowerCase() };
  FICHA.forEach(k => { datos[k] = $('#f-' + k).value.trim().slice(0, 300); });
  try {
    await setDoc(doc(db, 'usuarios', yo.uid), { ...datos, creado: (perfil && perfil.creado) || serverTimestamp() }, { merge: true });
    perfil = { ...(perfil || {}), ...datos }; pintarSaludo(); pintarYo(); pintarPlan();
    fichaEditando = false; llenarFicha(); scrollTo({ top: 0, behavior: 'smooth' });
    toast('Ficha guardada ⚡');
  } catch (err) { fallo(err); }
});

// ---------- carreras ----------
let CARRERAS = [], INSC = [];
function pintarCarreras() {
  const hoy = ahora().fecha, el = $('#lista-carreras');
  const prox = CARRERAS.filter(c => c.fecha >= hoy).sort((a, b) => a.fecha.localeCompare(b.fecha));
  const pas = CARRERAS.filter(c => c.fecha < hoy).sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, 10);
  const tarjeta = c => {
    const ins = INSC.filter(i => i.carrera === c.id), mia = yo && ins.find(i => i.uid === yo.uid), paso = c.fecha < hoy, u = linkSeguro(c.link);
    return `<div class="card${mia && !paso ? ' lima' : ''}" data-carrera="${esc(c.id)}">
      <div class="etiqueta">${fechaLarga(c.fecha)}</div><h3 style="margin-top:4px">${esc(c.nombre)}</h3>
      <p style="margin:6px 0 0">${[c.lugar, c.distancias].filter(Boolean).map(esc).join(' · ')}</p>
      <button class="link" data-anotados="${esc(c.id)}" style="color:inherit">${ins.length ? `${ins.length} del equipo ${paso ? 'corrieron' : 'anotados'}` : (paso ? '' : 'Todavía nadie se anotó')}</button>
      ${mia ? `<div class="dos"><div class="campo"><label>Mi distancia</label><input type="text" data-k="distancia" value="${esc(mia.distancia || '')}" maxlength="20" placeholder="Ej. 10K"></div>
        <div class="campo"><label>Mi tiempo</label><input type="text" data-k="tiempo" value="${esc(mia.tiempo || '')}" maxlength="20" placeholder="${paso ? 'Ej. 52:30' : 'Después de correr'}"></div></div>` : ''}
      <div class="botones">
        ${mia ? `<button class="btn ${paso ? 'lima' : 'negro'}" data-guardar-insc>Guardar</button>${paso ? '' : '<button class="btn borde" data-bajarme>Ya no voy</button>'}`
              : (paso ? '<button class="btn borde" data-anotarme>Yo la corrí</button>' : '<button class="btn lima" data-anotarme>Me anoto</button>')}
        ${u && !paso ? `<a class="btn borde" href="${esc(u)}" target="_blank" rel="noopener">Inscripción oficial</a>` : ''}
      </div></div>`;
  };
  el.innerHTML = (prox.length ? prox.map(tarjeta).join('') : `<div class="vacio-grande">${svg('carreras')}<b>No hay carreras cargadas</b>Cuando Fabi cargue una, te vas a poder anotar acá.</div>`) +
    (pas.length ? '<div class="etiqueta" style="margin:22px 0 10px">Carreras pasadas</div>' + pas.map(tarjeta).join('') : '');
  pintarStats(); pintarCalendario();
  if (esAdmin) pintarCarrerasPanel();
}
$('#lista-carreras').addEventListener('click', async e => {
  const card = e.target.closest('[data-carrera]'); if (!card) return;
  const id = card.dataset.carrera, ref = doc(db, 'inscripciones', `${id}_${yo.uid}`);
  if (e.target.closest('[data-anotados]')) return verAnotados(id);
  if (!nombre() && (e.target.closest('[data-anotarme]'))) return pedirNombre(true);
  try {
    if (e.target.closest('[data-anotarme]')) { await setDoc(ref, { uid: yo.uid, nombre: nombre(), carrera: id, distancia: '', tiempo: '', creado: serverTimestamp() }); toast('¡Anotado! ⚡'); }
    if (e.target.closest('[data-bajarme]')) { await deleteDoc(ref); toast('Listo, te bajaste'); }
    if (e.target.closest('[data-guardar-insc]')) {
      const v = k => card.querySelector(`[data-k="${k}"]`).value.trim().slice(0, 20);
      await updateDoc(ref, { distancia: v('distancia'), tiempo: v('tiempo') }); toast('Guardado ⚡');
    }
  } catch (err) { fallo(err); }
});
function verAnotados(id) {
  const c = CARRERAS.find(x => x.id === id); if (!c) return;
  const ins = INSC.filter(i => i.carrera === id).sort((a, b) => a.nombre.localeCompare(b.nombre));
  $('#ha-tit').textContent = c.nombre;
  $('#ha-lista').innerHTML = ins.length ? ins.map(i => `<li><span>${esc(i.nombre)}</span><span>${esc([i.distancia, i.tiempo].filter(Boolean).join(' · '))}</span></li>`).join('') : '<li class="vacio">Nadie todavía.</li>';
  $('#hoja-anotados').classList.add('ver');
}


// ---------- carreras destacadas (datos sacados de la web de cada carrera, 3/12/2026) ----------
const DESTACADAS = [
  { nombre: 'Jujuy Fuerza Sagrada by UTMB', url: 'https://jujuy.utmb.world/es', hasta: '2027-04-04',
    fecha: '31 de marzo al 4 de abril de 2027', lugar: 'Puna y Andes de Jujuy', dist: ['88K', '50K', '35K', '21K', '12K', '5K'], estado: 'Cupos agotados',
    logo: 'https://img.utmb.world/image/upload/q_auto/f_auto/c_fill,g_auto/if_w_gt_1920/c_scale,w_1920/if_end/v1/jujuy/logo_Jujuy_Fuerza_Natural_by_UTMB_B_427d2bb1fc?_a=ATADJd80',
    foto: 'https://img.utmb.world/image/upload/q_auto/f_auto/c_fill,g_auto/if_w_gt_1920/c_scale,w_1920/if_end/v1/jujuy/Jujuy_UTMB_19_1_47ae742325?_a=ATADJd80',
    fondo: 'linear-gradient(135deg,#3a1d12,#b5532e)', acento: '#F2A65A' },
  { nombre: 'Patagonia Run', url: 'https://patagoniarun.com/', hasta: '2027-04-11',
    fecha: '7 al 11 de abril de 2027', lugar: 'San Martín de los Andes, Neuquén', dist: ['12K', '21K', '42K', '70K', '110K', '100 millas'], estado: 'Inscripciones abiertas',
    logo: 'https://patagoniarun.com/wp-content/uploads/2026/01/Logo-PR-2026-Comb.webp',
    foto: 'https://patagoniarun.com/wp-content/uploads/2026/04/hero-2027-100mi-1536x864.jpg',
    fondo: 'linear-gradient(135deg,#0f2a3a,#2f6b5a)', acento: '#8FD3C1' },
  { nombre: 'Raid de los Andes', url: 'https://raidandes.com/', hasta: '2027-05-16',
    fecha: '15 y 16 de mayo de 2027', lugar: 'Quebrada de Humahuaca, Jujuy', dist: ['Etapa 1: 12K Salinas Grandes', 'Etapa 2: 24K Cerro de los 7 Colores'], estado: '2 etapas',
    logo: 'https://raidandes.com/wp-content/uploads/2026/10/raidlogo.png', foto: '',
    fondo: 'linear-gradient(135deg,#5b2a6e 0%,#b0413e 40%,#d98a3d 70%,#3f7f6b 100%)', acento: '#F6C453' }
];
const CALENDARIO = { nombre: 'Calendario de trail de Argentina', url: 'https://www.trailrunning.ar/calendario',
  texto: 'Todas las carreras de trail del país, con filtros por región y distancia. Más de 50 próximas.', logo: 'https://www.trailrunning.ar/images/logo-parche.png' };
function pintarDestacadas() {
  const hoy = ahora().fecha;
  const placa = d => `<div class="placa"><img src="${esc(d.logo)}" alt="${esc(d.nombre)}" referrerpolicy="no-referrer" onerror="this.parentNode.remove()"></div>`;
  $('#destacadas').innerHTML = DESTACADAS.filter(d => d.hasta >= hoy).map(d => `
    <a class="dest" href="${esc(d.url)}" target="_blank" rel="noopener" style="--fondo:${d.fondo};--acento:${d.acento}">
      ${d.foto ? `<div class="foto" style="background-image:url('${esc(d.foto)}')"></div>` : ''}
      <div class="in">${placa(d)}
        <div><h3>${esc(d.nombre)}</h3><div class="datos">${esc(d.fecha)} · ${esc(d.lugar)}</div>
          <div class="dist">${d.dist.map(x => `<b>${esc(x)}</b>`).join('')}</div></div>
        <div class="pie-d"><span class="estado-d">${esc(d.estado)}</span><span class="ir">Ver la carrera →</span></div>
      </div></a>`).join('') + `
    <a class="dest" href="${esc(CALENDARIO.url)}" target="_blank" rel="noopener" style="--fondo:linear-gradient(135deg,#111,#2a2a2a);--acento:#C6F432;min-height:0">
      <div class="in" style="min-height:0">${placa(CALENDARIO)}
        <div><h3>${esc(CALENDARIO.nombre)}</h3><div class="datos">${esc(CALENDARIO.texto)}</div></div>
        <div class="pie-d"><span class="estado-d">trailrunning.ar</span><span class="ir">Ver calendario →</span></div>
      </div></a>`;
}
pintarDestacadas();

// ---------- calendario 2027 del equipo (lista de Germán, 3/12/2026; fechas y distancias exactas cuando se confirmen) ----------
const CAL_ZAP = [
  ['Marzo', [['New Balance Salta', 'Salta', '21K']]],
  ['Abril', [['Trail León (Secretaría de Gobierno)', 'León, Jujuy', '']]],
  ['Mayo', [['Champa Ultra Race', 'Córdoba', '10K, 16K, 24K, 30K, 42K y 60K']]],
  ['Junio', [['Running Trip', 'Salta', ''], ['Nono Trail Run', 'Nono, Córdoba', '12K, 23K, 42K y 60K']]],
  ['Agosto', [['Carrera de la Secretaría', 'Jujuy', ''], ['Media Maratón de Buenos Aires', 'Ciudad de Buenos Aires', '21K']]],
  ['Septiembre', [['Lomas Trail', 'Monterrico, Jujuy', '']]],
  ['Octubre', [['Huatch', 'Córdoba', ''], ['Carrera de la Secretaría', 'Jujuy', ''], ['Carrera en Cafayate', 'Cafayate, Salta', ''], ['Carrera solidaria del Hospital de Niños', 'Jujuy', '']]],
  ['Noviembre', [['Jujuy Corre', 'San Salvador de Jujuy', ''], ['Chalchani', 'Jujuy', '']]]
];
// Cada carrera del calendario tiene un id fijo; tildarla guarda una inscripción "cal-<id>" (mismas reglas que las carreras de Fabi).
const slug = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const CAL_LISTA = CAL_ZAP.flatMap(([mes, l]) => l.map(([n, lugar, d]) => ({ id: 'cal-' + slug(mes + '-' + n), mes, nombre: n, lugar, dist: d })));
const calDe = id => CAL_LISTA.find(c => c.id === id);
function pintarCalendario() {
  $('#calendario-zap').innerHTML = CAL_ZAP.map(([mes, l]) => `<div class="cal-mes"><b>${mes.slice(0, 3)}</b><div>${l.map(([n]) => {
    const c = CAL_LISTA.find(x => x.mes === mes && x.nombre === n), ins = INSC.filter(i => i.carrera === c.id), mia = yo && ins.some(i => i.uid === yo.uid);
    return `<div class="cal-car"><button class="tilde${mia ? ' on' : ''}" data-tildar="${c.id}" aria-pressed="${mia}" aria-label="Voy a ${esc(c.nombre)}">${mia ? '✓' : ''}</button>
      <div><strong>${esc(c.nombre)}</strong><small>${esc(c.lugar)} · ${esc(c.dist || 'Distancias a confirmar')}</small>
      ${ins.length ? `<button class="link cal-quien" data-quien="${c.id}">${ins.length} del equipo ${ins.length === 1 ? 'va' : 'van'}</button>` : ''}</div></div>`;
  }).join('')}</div></div>`).join('');
  pintarMisCarreras();
  if (esAdmin) pintarQuienVa();
}
pintarCalendario();
$('#calendario-zap').addEventListener('click', async e => {
  const q = e.target.closest('[data-quien]');
  if (q) { const c = calDe(q.dataset.quien), ins = INSC.filter(i => i.carrera === c.id).sort((a, b) => a.nombre.localeCompare(b.nombre));
    $('#ha-tit').textContent = c.nombre; $('#ha-lista').innerHTML = ins.map(i => `<li><span>${esc(i.nombre)}</span></li>`).join('');
    $('#hoja-anotados').classList.add('ver'); return; }
  const b = e.target.closest('[data-tildar]'); if (!b) return;
  if (!nombre()) return pedirNombre(true);
  const id = b.dataset.tildar, ref = doc(db, 'inscripciones', `${id}_${yo.uid}`), estaba = b.classList.contains('on');
  b.classList.toggle('on', !estaba); b.textContent = estaba ? '' : '✓';
  try {
    if (estaba) { await deleteDoc(ref); toast('Listo, la sacaste de tus carreras'); }
    else { await setDoc(ref, { uid: yo.uid, nombre: nombre(), carrera: id, distancia: '', tiempo: '', creado: serverTimestamp() }); toast('¡Sumada a tus carreras! ⚡'); }
  } catch (err) { b.classList.toggle('on', estaba); b.textContent = estaba ? '✓' : ''; fallo(err); }
});
// Lista de carreras de una persona: las del calendario que tildó y las de Fabi en las que se anotó.
function carrerasDe(uid) {
  const hoy = ahora().fecha;
  return INSC.filter(i => i.uid === uid).map(i => {
    const c = calDe(i.carrera);
    if (c) return { orden: CAL_ZAP.findIndex(([m]) => m === c.mes) + 100, txt: c.nombre, sub: `${c.mes} 2027 · ${c.lugar}` };
    const k = CARRERAS.find(x => x.id === i.carrera);
    if (k && k.fecha >= hoy) return { orden: +k.fecha.replace(/-/g, '') / 1e9, txt: k.nombre, sub: `${fechaLarga(k.fecha)}${i.distancia ? ' · ' + i.distancia : ''}` };
    return null;
  }).filter(Boolean).sort((a, b) => a.orden - b.orden);
}
function pintarMisCarreras() {
  if (!yo) return;
  const l = carrerasDe(yo.uid);
  $('#mis-carreras').innerHTML = l.length ? l.map(c => `<li><span class="adj-nom"><b>${esc(c.txt)}</b><small>${esc(c.sub)}</small></span></li>`).join('')
    : '<li class="vacio">Todavía no tildaste ninguna. Entrá a Carreras y marcá las que vas a correr.</li>';
}
function pintarQuienVa() {
  const filas = CAL_LISTA.map(c => ({ c, ins: INSC.filter(i => i.carrera === c.id) })).filter(f => f.ins.length);
  $('#p-quien').innerHTML = filas.length ? filas.map(f => `<li style="display:block"><b>${esc(f.c.nombre)}</b> <span class="tag">${f.c.mes.slice(0, 3)}</span> <span class="tag ok">${f.ins.length}</span>
    <div style="color:#cfcfcb;margin-top:4px;font-size:14px">${f.ins.map(i => esc(i.nombre)).sort().join(', ')}</div></li>`).join('')
    : '<li class="vacio">Todavía nadie tildó carreras del calendario.</li>';
}

// ---------- mis pagos ----------
let misPagos = [];
function pintarMisPagos() {
  const l = misPagos.slice().sort((a, b) => b.mes.localeCompare(a.mes));
  $('#lista-pagos').innerHTML = l.length ? l.map(p => `<li><span style="text-transform:capitalize">${nombreMes(p.mes)} ${p.mes.slice(0, 4)}</span>${p.estado === 'confirmado' ? '<span class="tag ok">Pagó ✓</span>' : '<span class="tag av">Falta confirmar</span>'}</li>`).join('')
    : '<li class="vacio">Todavía no hay pagos registrados.</li>';
}

// ---------- estadísticas ----------
function pintarStats() {
  const a = ahora(), mes = a.fecha.slice(0, 7);
  const delMes = misFui.filter(f => f.slice(0, 7) === mes).length;
  let posibles = 0;
  for (let d = mes + '-01'; d <= a.fecha; d = sumarDias(d, 1)) if (DIAS_ENTRENO.includes(new Date(d + 'T12:00:00Z').getUTCDay())) posibles++;
  $('#es-mes').textContent = delMes;
  $('#es-pct').textContent = posibles ? Math.min(100, Math.round(delMes / posibles * 100)) + '%' : '–';
  // Racha: semanas seguidas con al menos un entreno (esta semana cuenta si ya fue; si no, desde la anterior).
  const semanas = new Set(misFui.map(lunesDe));
  let l = lunesDe(a.fecha), racha = 0;
  if (!semanas.has(l)) l = sumarDias(l, -7);
  while (semanas.has(l)) { racha++; l = sumarDias(l, -7); }
  $('#es-racha').textContent = racha;
  const meses = [];
  for (let k = 5; k >= 0; k--) { const d = new Date(mes + '-15T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - k); meses.push(d.toISOString().slice(0, 7)); }
  const cuenta = meses.map(m => misFui.filter(f => f.slice(0, 7) === m).length), max = Math.max(1, ...cuenta);
  $('#es-barras').innerHTML = meses.map((m, i) => `<div><b>${cuenta[i]}</b><i style="height:${Math.round(cuenta[i] / max * 85)}%"></i>${MESES[+m.slice(5, 7) - 1].slice(0, 3)}</div>`).join('');
  const hoy = a.fecha;
  $('#es-carreras').textContent = yo ? INSC.filter(i => i.uid === yo.uid && (CARRERAS.find(c => c.id === i.carrera) || {}).fecha < hoy).length : 0;
  $('#es-total').textContent = misFui.length;
}

// ---------- panel de Fabi: chats, comentarios, publicaciones, carreras, fichas ----------
let MSJ_TODOS = [], COMENT = [], chatAbierto = null;
function chatsSinLeer() {
  const por = {};
  MSJ_TODOS.forEach(m => { if (m.de === 'corredor' && ms(m.creado) > visto('chat_' + m.uid)) por[m.uid] = 1; });
  return Object.keys(por).length;
}
function pintarChatsPanel() {
  const por = {};
  MSJ_TODOS.forEach(m => { (por[m.uid] = por[m.uid] || []).push(m); });
  const filas = Object.entries(por).map(([uid, l]) => {
    const ult = l.reduce((a, b) => ms(a.creado) > ms(b.creado) ? a : b);
    const nuevo = l.some(m => m.de === 'corredor' && ms(m.creado) > visto('chat_' + uid));
    const u = P.usuarios.find(x => x.id === uid);
    return { uid, nombre: (u && u.nombre) || ult.nombre, ult, nuevo };
  }).sort((a, b) => ms(b.ult.creado) - ms(a.ult.creado));
  $('#p-chats').innerHTML = filas.length ? filas.map(f => `<li class="click" data-chat="${esc(f.uid)}"><span><b>${esc(f.nombre)}</b>${f.nuevo ? ' <span class="tag ok">Nuevo</span>' : ''}<br><small style="color:var(--gris)">${esc(f.ult.texto.slice(0, 60))}</small></span><span class="tag">${fechaCorta(f.ult.creado)}</span></li>`).join('')
    : '<li class="vacio">Todavía nadie te escribió.</li>';
  if (chatAbierto) pintarChatAbierto();
  pintarMenu();
}
function abrirChat(uid) {
  chatAbierto = uid;
  const u = P.usuarios.find(x => x.id === uid), m = MSJ_TODOS.find(x => x.uid === uid);
  $('#hc-tit').textContent = (u && u.nombre) || (m && m.nombre) || 'Corredor';
  $('#hoja-ficha').classList.remove('ver');
  $('#hoja-chat').classList.add('ver');
  pintarChatAbierto();
}
function pintarChatAbierto() {
  const l = MSJ_TODOS.filter(m => m.uid === chatAbierto);
  $('#hc-chat').innerHTML = l.length ? burbujas(l, true) : '<p class="vacio">Sin mensajes todavía. Escribile vos.</p>';
  try { localStorage.setItem('zap_visto_chat_' + chatAbierto, Date.now()); } catch (e) {}
}
$('#p-chats').addEventListener('click', e => { const li = e.target.closest('[data-chat]'); if (li) abrirChat(li.dataset.chat); });
$('#hoja-chat').addEventListener('click', e => { if (e.target === $('#hoja-chat') || e.target.closest('[data-cerrar-hoja]')) { chatAbierto = null; pintarChatsPanel(); } });
$('#hc-btn').addEventListener('click', async () => {
  const t = $('#hc-in').value.trim().slice(0, 1000); if (!t || !chatAbierto) return;
  const u = P.usuarios.find(x => x.id === chatAbierto), m = MSJ_TODOS.find(x => x.uid === chatAbierto);
  $('#hc-in').value = '';
  try { await addDoc(collection(db, 'mensajes'), { uid: chatAbierto, nombre: (u && u.nombre) || (m && m.nombre) || '', texto: t, de: 'coach', creado: serverTimestamp() }); }
  catch (err) { $('#hc-in').value = t; fallo(err); }
});
function pintarComentPanel() {
  const l = COMENT.slice().sort((a, b) => b.fecha.localeCompare(a.fecha) || ms(b.creado) - ms(a.creado));
  $('#p-coment').innerHTML = l.length ? l.map(c => `<li class="click" data-chat="${esc(c.uid)}" style="display:block"><b>${esc(c.nombre)}</b> <span class="tag">${NOMBRES[new Date(c.fecha + 'T12:00:00Z').getUTCDay()]} ${diaMes(c.fecha)}</span><div style="color:#cfcfcb;margin-top:4px;white-space:pre-line">${esc(c.texto)}</div></li>`).join('')
    : '<li class="vacio">Nadie comentó todavía.</li>';
}
$('#p-coment').addEventListener('click', e => { const li = e.target.closest('[data-chat]'); if (li) abrirChat(li.dataset.chat); });
function pintarPubsPanel() {
  const nom = { notificacion: 'Notificación', cartelera: 'Cartelera', nota: 'Nota', contenido: 'Contenido' };
  const l = PUBS.slice().sort((a, b) => ms(b.creado) - ms(a.creado)).slice(0, 15);
  $('#p-pubs').innerHTML = l.map(p => `<li><span><span class="tag">${nom[p.tipo] || p.tipo}</span> ${esc(p.titulo || '')}</span><button class="mini gris" data-borrar-pub="${esc(p.id)}">Borrar</button></li>`).join('');
}
$('#pub-tipo').addEventListener('change', () => $('#pub-autor-c').classList.toggle('oculto', $('#pub-tipo').value !== 'nota'));
$('#pub-autor-c').classList.add('oculto');
$('#btn-publicar').addEventListener('click', async () => {
  const d = { tipo: $('#pub-tipo').value, titulo: $('#pub-titulo').value.trim(), texto: $('#pub-texto').value.trim(), link: $('#pub-link').value.trim(), autor: $('#pub-tipo').value === 'nota' ? $('#pub-autor').value.trim() : '' };
  if (!d.titulo) { $('#pub-titulo').focus(); toast('Poné un título'); return; }
  if (d.link && !linkSeguro(d.link)) d.link = 'https://' + d.link;
  try {
    await addDoc(collection(db, 'publicaciones'), { ...d, creado: serverTimestamp() });
    ['#pub-titulo', '#pub-texto', '#pub-link', '#pub-autor'].forEach(k => { $(k).value = ''; });
    toast('Publicado ⚡');
  } catch (err) { fallo(err); }
});
let borrarPend = null;
$('#p-pubs').addEventListener('click', async e => {
  const b = e.target.closest('[data-borrar-pub]'); if (!b) return;
  if (borrarPend !== b.dataset.borrarPub) { borrarPend = b.dataset.borrarPub; b.textContent = '¿Seguro?'; return; }
  try { await deleteDoc(doc(db, 'publicaciones', b.dataset.borrarPub)); toast('Borrado'); } catch (err) { fallo(err); }
});
function pintarCarrerasPanel() {
  const l = CARRERAS.slice().sort((a, b) => b.fecha.localeCompare(a.fecha));
  $('#p-carreras').innerHTML = l.map(c => `<li><span>${esc(c.nombre)}<br><small style="color:var(--gris)">${diaMes(c.fecha)} · ${INSC.filter(i => i.carrera === c.id).length} anotados</small></span><span style="display:flex;gap:6px"><button class="mini gris" data-ver-insc="${esc(c.id)}">Ver</button><button class="mini gris" data-borrar-car="${esc(c.id)}">Borrar</button></span></li>`).join('');
}
$('#btn-carrera').addEventListener('click', async () => {
  const d = { nombre: $('#car-nombre').value.trim(), fecha: $('#car-fecha').value, distancias: $('#car-dist').value.trim(), lugar: $('#car-lugar').value.trim(), link: $('#car-link').value.trim() };
  if (!d.nombre || !d.fecha) { toast('Poné nombre y fecha'); return; }
  if (d.link && !linkSeguro(d.link)) d.link = 'https://' + d.link;
  try {
    await addDoc(collection(db, 'carreras'), { ...d, creado: serverTimestamp() });
    ['#car-nombre', '#car-fecha', '#car-dist', '#car-lugar', '#car-link'].forEach(k => { $(k).value = ''; });
    toast('Carrera cargada ⚡');
  } catch (err) { fallo(err); }
});
$('#p-carreras').addEventListener('click', async e => {
  const v = e.target.closest('[data-ver-insc]'); if (v) return verAnotados(v.dataset.verInsc);
  const b = e.target.closest('[data-borrar-car]'); if (!b) return;
  if (borrarPend !== b.dataset.borrarCar) { borrarPend = b.dataset.borrarCar; b.textContent = '¿Seguro?'; return; }
  try { await deleteDoc(doc(db, 'carreras', b.dataset.borrarCar)); toast('Carrera borrada'); } catch (err) { fallo(err); }
});
function pintarFichasPanel() {
  const l = P.usuarios.filter(u => u.id !== (yo && yo.uid)).sort((a, b) => (a.nombre || '').localeCompare(b.nombre || ''));
  $('#p-fichas').innerHTML = l.length ? l.map(u => `<li class="click" data-ficha="${esc(u.id)}"><span>${esc([u.nombre, u.apellido].filter(Boolean).join(' ') || u.email || 'Sin nombre')}</span><span class="tag${u.grupo ? ' ok' : ''}">${esc(u.grupo || 'Sin grupo')}</span></li>`).join('')
    : '<li class="vacio">Todavía no hay corredores registrados.</li>';
}
$('#p-fichas').addEventListener('click', e => {
  const li = e.target.closest('[data-ficha]'); if (!li) return;
  const u = P.usuarios.find(x => x.id === li.dataset.ficha); if (!u) return;
  $('#hf-tit').textContent = [u.nombre, u.apellido].filter(Boolean).join(' ') || 'Corredor';
  const campos = ['email', ...FICHA.filter(k => k !== 'apellido')];
  $('#hf-dl').innerHTML = campos.map(k => `<dt>${FICHA_TXT[k]}</dt><dd>${esc(k === 'nacimiento' && u[k] ? u[k].split('-').reverse().join('/') : (u[k] || '–'))}</dd>`).join('');
  $('#hf-chat').onclick = () => abrirChat(u.id);
  adjuntosDeFicha(u.id, $('#hf-tit').textContent);
  const cs = carrerasDe(u.id);
  $('#hf-car').innerHTML = cs.length ? cs.map(c => `<li><span class="adj-nom"><b>${esc(c.txt)}</b><small>${esc(c.sub)}</small></span></li>`).join('') : '<li class="vacio">No tildó ninguna todavía.</li>';
  $('#hoja-ficha').classList.add('ver');
});

// ---------- adjuntos de la ficha (apto médico, estudios) ----------
// Se guardan en Firestore partidos en pedazos (el plan gratis de Firebase no incluye Storage).
// Al verlos o guardarlos quedan copiados en el celu (caché "zap-adjuntos") para abrirlos sin señal.
const PARTE = 700000, MAX_BYTES = 6 * 1024 * 1024, CACHE_ADJ = 'zap-adjuntos';
let ADJ = [], adjGuardados = new Set();
const claveAdj = id => new Request(location.origin + '/__adjunto__/' + id);
const leerAdjLocal = uid => { try { return JSON.parse(localStorage.getItem('zap_adj_' + uid) || '[]'); } catch (e) { return []; } };
const tamTxt = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
async function refrescarGuardados() {
  adjGuardados = new Set();
  try { const c = await caches.open(CACHE_ADJ); (await c.keys()).forEach(r => adjGuardados.add(r.url.split('/').pop())); } catch (e) {}
}
async function pintarAdjuntos() {
  await refrescarGuardados();
  const l = ADJ.slice().sort((a, b) => (b.creadoMs || 0) - (a.creadoMs || 0));
  $('#lista-adj').innerHTML = l.length ? l.map(a => `<li><span class="adj-nom"><b>${esc(a.tipo)}</b><small>${esc(a.archivo)} · ${tamTxt(a.tam)}</small>
      ${adjGuardados.has(a.id) ? '<span class="tag guardado">✓ Guardado en el celu</span>' : ''}</span>
      <span class="adj-btns"><button class="mini lima" data-ver-adj="${esc(a.id)}">${adjGuardados.has(a.id) ? 'Ver' : 'Guardar en el celu'}</button><button class="mini gris" data-borrar-adj="${esc(a.id)}">Borrar</button></span></li>`).join('')
    : '<li class="vacio">Todavía no subiste nada.</li>';
}
function achicarImagen(file) {
  return new Promise((ok, mal) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 2000 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
      c.toBlob(b => b ? ok(b) : mal(new Error('imagen')), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(u); ok(file); };
    img.src = u;
  });
}
const aBase64 = blob => new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = mal; r.readAsDataURL(blob); });
$('#btn-adj').addEventListener('click', () => $('#adj-file').click());
$('#adj-file').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file || !yo) return;
  const est = $('#adj-estado'), btn = $('#btn-adj');
  try {
    const esImg = /^image\//.test(file.type);
    const blob = esImg ? await achicarImagen(file) : file;
    if (blob.size > MAX_BYTES) { est.textContent = 'Es muy pesado (máximo 6 MB). Probá sacarle una foto en vez de subir el PDF.'; return; }
    btn.disabled = true; est.textContent = 'Subiendo…';
    const b64 = await aBase64(blob), partes = Math.ceil(b64.length / PARTE);
    const ref = doc(collection(db, 'adjuntos'));
    for (let i = 0; i < partes; i++) {
      est.textContent = partes > 1 ? `Subiendo… ${Math.round(i / partes * 100)}%` : 'Subiendo…';
      await setDoc(doc(db, 'adjuntos_partes', `${ref.id}_${i}`), { uid: yo.uid, adj: ref.id, i, datos: b64.slice(i * PARTE, (i + 1) * PARTE) });
    }
    const nombreArch = esImg && blob !== file ? file.name.replace(/\.[^.]+$/, '') + '.jpg' : file.name;
    await setDoc(ref, { uid: yo.uid, nombre: nombre(), archivo: nombreArch.slice(0, 100), tipo: $('#adj-tipo').value, mime: blob.type || 'application/octet-stream', tam: blob.size, partes, creado: serverTimestamp() });
    try { const c = await caches.open(CACHE_ADJ); await c.put(claveAdj(ref.id), new Response(blob, { headers: { 'Content-Type': blob.type } })); } catch (e2) {}
    pintarAdjuntos(); est.textContent = ''; toast('¡Subido! Ya quedó en tu ficha ⚡');
  } catch (err) { est.textContent = ''; fallo(err); }
  btn.disabled = false;
});
async function traerAdjunto(a) {
  try { const c = await caches.open(CACHE_ADJ), r = await c.match(claveAdj(a.id)); if (r) return await r.blob(); } catch (e) {}
  const s = await getDocs(query(collection(db, 'adjuntos_partes'), where('uid', '==', a.uid), where('adj', '==', a.id)));
  const b64 = s.docs.map(d => d.data()).sort((x, y) => x.i - y.i).map(x => x.datos).join('');
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: a.mime });
  try { const c = await caches.open(CACHE_ADJ); await c.put(claveAdj(a.id), new Response(blob, { headers: { 'Content-Type': a.mime } })); } catch (e) {}
  return blob;
}
let urlAdj = null;
async function verAdjunto(a, quien) {
  $('#hv-tit').textContent = a.tipo; $('#hv-sub').textContent = (quien ? quien + ' · ' : '') + a.archivo;
  $('#hv-prev').innerHTML = '<p class="vacio">Cargando…</p>';
  $('#hv-abrir').classList.add('oculto'); $('#hv-bajar').classList.add('oculto');
  $('#hoja-ficha').classList.remove('ver'); $('#hoja-adj').classList.add('ver');
  try {
    const blob = await traerAdjunto(a);
    if (urlAdj) URL.revokeObjectURL(urlAdj);
    urlAdj = URL.createObjectURL(blob);
    $('#hv-prev').innerHTML = /^image\//.test(a.mime) ? `<img src="${urlAdj}" alt="" style="width:100%;border-radius:12px;display:block">` : `<div class="vacio-grande" style="padding:20px">${svg('notas')}<b>PDF listo</b>Tocá “Abrir” para verlo.</div>`;
    $('#hv-abrir').href = urlAdj; $('#hv-bajar').href = urlAdj; $('#hv-bajar').download = a.archivo;
    $('#hv-abrir').classList.remove('oculto'); $('#hv-bajar').classList.remove('oculto');
    if (a.uid === (yo && yo.uid)) pintarAdjuntos();
  } catch (err) {
    $('#hv-prev').innerHTML = `<p class="vacio">${navigator.onLine ? 'No se pudo abrir. Probá de nuevo.' : 'Sin señal y todavía no estaba guardado en el celu. Abrilo cuando tengas internet y queda guardado.'}</p>`;
    console.error(err);
  }
}
$('#lista-adj').addEventListener('click', async e => {
  const v = e.target.closest('[data-ver-adj]'); if (v) return verAdjunto(ADJ.find(a => a.id === v.dataset.verAdj));
  const b = e.target.closest('[data-borrar-adj]'); if (!b) return;
  if (borrarPend !== b.dataset.borrarAdj) { borrarPend = b.dataset.borrarAdj; b.textContent = '¿Seguro?'; return; }
  const a = ADJ.find(x => x.id === b.dataset.borrarAdj); if (!a) return;
  try {
    await deleteDoc(doc(db, 'adjuntos', a.id));
    for (let i = 0; i < a.partes; i++) await deleteDoc(doc(db, 'adjuntos_partes', `${a.id}_${i}`));
    try { const c = await caches.open(CACHE_ADJ); await c.delete(claveAdj(a.id)); } catch (e2) {}
    toast('Borrado');
  } catch (err) { fallo(err); }
});
async function adjuntosDeFicha(uid, quien) {
  const el = $('#hf-adj'); el.innerHTML = '<li class="vacio">Cargando…</li>';
  try {
    const s = await getDocs(query(collection(db, 'adjuntos'), where('uid', '==', uid)));
    const l = s.docs.map(d => ({ id: d.id, ...d.data() }));
    el.innerHTML = l.length ? l.map(a => `<li><span class="adj-nom"><b>${esc(a.tipo)}</b><small>${esc(a.archivo)}</small></span><button class="mini lima" data-ver-adj2="${esc(a.id)}">Ver</button></li>`).join('') : '<li class="vacio">No subió nada todavía.</li>';
    el.onclick = e => { const b = e.target.closest('[data-ver-adj2]'); if (b) verAdjunto(l.find(a => a.id === b.dataset.verAdj2), quien); };
  } catch (err) { el.innerHTML = '<li class="vacio">No se pudieron cargar.</li>'; console.error(err); }
}

// ---------- pestañas ----------
const VISTAS = ['inicio', 'plan', 'cuota', 'yo', 'fabi', 'avisos', 'notas', 'cartelera', 'mensajes', 'ficha', 'carreras', 'pagos', 'stats'];
const VISTO_DE = { avisos: 'notificacion', notas: 'nota', cartelera: 'cartelera', mensajes: 'mensajes' };
function ir(v) {
  if (!VISTAS.includes(v) || (v === 'fabi' && !esAdmin)) v = 'inicio';
  vistaActual = v;
  if (v === 'ficha') { fichaEditando = false; llenarFicha(); }
  if (v === 'stats') pintarStats();
  // Al salir de una sección, lo que había quedó visto (así el "NUEVO" se ve mientras está adentro).
  if (ir.ant && VISTO_DE[ir.ant] && ir.ant !== v) { marcarVisto(VISTO_DE[ir.ant]); pintarPubs(); }
  if (VISTO_DE[v]) marcarVisto(VISTO_DE[v]);
  ir.ant = v;
  pintarMenu();
  document.querySelectorAll('.vista').forEach(s => s.classList.toggle('activa', s.id === 'v-' + v));
  document.querySelectorAll('nav button').forEach(b => { if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  scrollTo({ top: 0 });
  if (location.hash !== '#' + v) history.replaceState(null, '', location.pathname + location.search + '#' + v);
}
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => ir(b.dataset.v)));

// ---------- instalar ----------
const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ua = navigator.userAgent;
const esIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const esSafari = esIOS && !/CriOS|FxiOS|EdgiOS|Instagram|FBAN|FBAV/.test(ua);
const noInstalar = () => { try { return localStorage.getItem('zap_no_instalar') === '1'; } catch (e) { return false; } };
let evInstalar = null;
if (!instalada && !noInstalar()) {
  if (esSafari) { $('#instalar-ios').classList.remove('oculto'); $('#instalar').classList.add('ver'); }
  else if (esIOS || /Instagram|FBAN|FBAV/.test(ua)) { $('#instalar-otro').classList.remove('oculto'); $('#instalar').classList.add('ver'); }
}
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); evInstalar = e;
  if (instalada || noInstalar()) return;
  $('#instalar-otro').classList.add('oculto');
  $('#instalar-android').classList.remove('oculto'); $('#instalar').classList.add('ver');
});
$('#btn-instalar').addEventListener('click', async () => {
  if (!evInstalar) return;
  evInstalar.prompt(); await evInstalar.userChoice; evInstalar = null;
  $('#instalar').classList.remove('ver');
});
addEventListener('appinstalled', () => $('#instalar').classList.remove('ver'));
$('#instalar-cerrar').addEventListener('click', () => { try { localStorage.setItem('zap_no_instalar', '1'); } catch (e) {} $('#instalar').classList.remove('ver'); });

// ---------- sesión ----------
onAuthStateChanged(auth, async user => {
  cortar(); voyFecha = null; misFui = []; miPago = null; perfil = null; esAdmin = false;
  PUBS = []; MSJ = []; ADJ = []; CARRERAS = []; INSC = []; misPagos = []; misComent = {}; MSJ_TODOS = []; COMENT = []; ir.ant = null;
  document.body.classList.remove('cargando');
  if (!user) {
    yo = null;
    document.body.classList.add('sin-sesion');
    $('#nav-fabi').classList.add('oculto'); document.querySelector('nav').classList.remove('cinco');
    pintarModo();
    return;
  }
  yo = user;
  document.body.classList.remove('sin-sesion');
  // Es coach si las reglas de seguridad le dejan ver la lista de corredores (el mail de la coach vive solo en las reglas).
  try { await getDocs(query(collection(db, 'usuarios'), limit(1))); esAdmin = true; } catch (e) { esAdmin = false; }
  $('#nav-fabi').classList.toggle('oculto', !esAdmin);
  document.querySelector('nav').classList.toggle('cinco', esAdmin);

  try { const s = await getDoc(doc(db, 'usuarios', user.uid)); perfil = s.exists() ? s.data() : null; } catch (e) { perfil = null; }
  pintarSaludo(); llenarFicha();
  if (!nombre()) pedirNombre(true);
  pintarYo(); pintarDatos(); pintarMenu(); pintarPubs(); pintarChat(); pintarCarreras(); pintarMisPagos();

  subs.push(onSnapshot(doc(db, 'config', 'app'), s => {
    REMOTO = s.exists() ? s.data() : {}; recomponer();
  }, () => {}));
  subs.push(onSnapshot(query(collection(db, 'registros'), where('uid', '==', user.uid), where('tipo', '==', 'fui')), s => {
    misFui = s.docs.map(d => d.data().fecha); pintarYo();
  }, err => console.error('fui', err)));
  subs.push(onSnapshot(doc(db, 'pagos', `${mesActual()}_${user.uid}`), s => { miPago = s.exists() ? s.data() : null; pintarPago(); }, () => {}));
  const err = k => e => console.error(k, e);
  subs.push(onSnapshot(query(collection(db, 'pagos'), where('uid', '==', user.uid)), s => { misPagos = s.docs.map(d => d.data()); pintarMisPagos(); }, err('mispagos')));
  subs.push(onSnapshot(collection(db, 'publicaciones'), s => { PUBS = s.docs.map(d => ({ id: d.id, ...d.data() })); pintarPubs(); }, err('pubs')));
  subs.push(onSnapshot(query(collection(db, 'mensajes'), where('uid', '==', user.uid)), s => { MSJ = s.docs.map(d => d.data()); pintarChat(); }, err('msj')));
  subs.push(onSnapshot(query(collection(db, 'comentarios'), where('uid', '==', user.uid)), s => { misComent = Object.fromEntries(s.docs.map(d => [d.data().fecha, d.data().texto])); pintarPlan(); }, err('coment')));
  ADJ = leerAdjLocal(user.uid); pintarAdjuntos();
  subs.push(onSnapshot(query(collection(db, 'adjuntos'), where('uid', '==', user.uid)), s => {
    ADJ = s.docs.map(d => { const x = d.data(); return { id: d.id, ...x, creado: null, creadoMs: ms(x.creado) }; });
    try { localStorage.setItem('zap_adj_' + user.uid, JSON.stringify(ADJ)); } catch (e) {}
    pintarAdjuntos();
  }, err('adj')));
  subs.push(onSnapshot(collection(db, 'carreras'), s => { CARRERAS = s.docs.map(d => ({ id: d.id, ...d.data() })); pintarCarreras(); }, err('carreras')));
  subs.push(onSnapshot(collection(db, 'inscripciones'), s => { INSC = s.docs.map(d => d.data()); pintarCarreras(); }, err('insc')));
  escucharVoy();
  if (esAdmin) { escucharPanel(); pintarFDA(); }
  const h = location.hash.slice(1);
  ir(VISTAS.includes(h) ? h : 'inicio');
});

// ---------- arranque ----------
pintarProximo(); pintarDatos();
setInterval(() => { pintarProximo(); escucharVoy(); }, 30000);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
